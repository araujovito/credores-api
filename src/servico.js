'use strict'
const crypto = require('node:crypto')
const { FONTES } = require('./config')
const { normalizarCpf, mascararCpf } = require('./cpf')
const { cifrar, decifrar, cifrarJson, decifrarJson, hmacCpf, sha256 } = require('./cripto')
const { transacao } = require('./banco')
const { validarResposta, ErroFonte } = require('./fornecedores/contrato')
const { consolidar } = require('./consolidar')
const { criarDatajud, analisarNumeroCnj } = require('./datajud')

class ErroServico extends Error {
  constructor(status, codigo, mensagem) { super(mensagem); this.status = status; this.codigo = codigo }
}
const invalido = (mensagem, codigo = 'dados_invalidos') => new ErroServico(400, codigo, mensagem)
const naoEncontrado = () => new ErroServico(404, 'nao_encontrado', 'Registro não encontrado ou já eliminado.')

const DIA = 86_400_000
const ASSINATURAS_TERMO = {
  'application/pdf': b => b.subarray(0, 5).toString('latin1') === '%PDF-',
  'image/png': b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
}

const ehData = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(v + 'T00:00:00Z').toISOString().startsWith(v)
const textoObrigatorio = (v, campo, max = 300) => {
  if (typeof v !== 'string' || !v.trim() || v.length > max) throw invalido(`Campo ${campo} obrigatório (até ${max} caracteres).`)
  return v.trim()
}

function criarServico({ db, config, fornecedores, datajud = criarDatajud(config.env) }) {
  const { chaveCifra, chaveHmac } = config
  const fuso = config.env.FUSO || 'America/Sao_Paulo'
  const hoje = () => new Intl.DateTimeFormat('sv-SE', { timeZone: fuso }).format(config.agora())
  const novoId = () => crypto.randomUUID()

  function auditar(operador, acao, alvo = null, detalhe = null) {
    db.prepare('insert into auditoria (em, operador, acao, alvo, detalhe) values (?, ?, ?, ?, ?)')
      .run(config.agora(), operador, acao, alvo, detalhe ? JSON.stringify(detalhe) : null)
  }

  // ---------- autorizações ----------

  function lerAutorizacao(linha) {
    const dados = decifrarJson(chaveCifra, linha.dados, `autorizacao:${linha.id}`)
    const hojeStr = hoje()
    const situacao = linha.revogada_em ? 'revogada'
      : linha.valida_ate < hojeStr ? 'vencida'
      : linha.concedida_em > hojeStr ? 'futura' : 'valida'
    return {
      id: linha.id,
      situacao,
      titular: { cpfMascarado: mascararCpf(dados.cpf), nome: dados.nome },
      finalidade: dados.finalidade,
      escopos: JSON.parse(linha.escopos),
      concedidaEm: linha.concedida_em,
      validaAte: linha.valida_ate,
      termo: { tipo: linha.termo_tipo, sha256: linha.termo_sha256 },
      registradaPor: linha.registrada_por,
      registradaEm: new Date(linha.registrada_em).toISOString(),
      revogadaEm: linha.revogada_em ? new Date(linha.revogada_em).toISOString() : null,
      revogadaPor: linha.revogada_por,
      _dados: dados,
    }
  }
  const publica = a => { const { _dados, ...resto } = a; return resto }

  function buscarAutorizacao(id) {
    const linha = db.prepare('select * from autorizacoes where id = ?').get(String(id))
    if (!linha) throw naoEncontrado()
    return lerAutorizacao(linha)
  }

  function registrarAutorizacao(operador, entrada = {}) {
    const cpf = normalizarCpf(entrada.cpf)
    if (!cpf) throw invalido('CPF inválido.', 'cpf_invalido')
    const nome = textoObrigatorio(entrada.nome, 'nome', 200)
    const finalidade = textoObrigatorio(entrada.finalidade, 'finalidade', 1000)
    const nascimento = entrada.nascimento ?? null
    if (nascimento !== null && !ehData(nascimento)) throw invalido('nascimento deve estar no formato AAAA-MM-DD.')
    const nomeMae = entrada.nomeMae == null ? null : textoObrigatorio(entrada.nomeMae, 'nomeMae', 200)
    const ufNascimento = entrada.ufNascimento == null ? null : String(entrada.ufNascimento).toUpperCase()
    if (ufNascimento !== null && !/^[A-Z]{2}$/.test(ufNascimento)) throw invalido('ufNascimento deve ter 2 letras (ex.: RJ).')

    const escopos = entrada.escopos
    if (!Array.isArray(escopos) || !escopos.length || escopos.some(e => !FONTES.includes(e)) || new Set(escopos).size !== escopos.length) {
      throw invalido(`escopos deve listar fontes autorizadas, sem repetição, entre: ${FONTES.join(', ')}.`)
    }
    const { concedidaEm, validaAte } = entrada
    if (!ehData(concedidaEm) || !ehData(validaAte)) throw invalido('concedidaEm e validaAte devem estar no formato AAAA-MM-DD.')
    if (concedidaEm > hoje()) throw invalido('concedidaEm não pode estar no futuro.')
    if (validaAte < concedidaEm || validaAte < hoje()) throw invalido('validaAte deve ser hoje ou depois, e não antes de concedidaEm.')

    const termo = entrada.termo
    if (!termo || !ASSINATURAS_TERMO[termo.tipo] || typeof termo.base64 !== 'string') {
      throw invalido('termo deve ter tipo (application/pdf, image/png ou image/jpeg) e base64.', 'termo_invalido')
    }
    const bytes = Buffer.from(termo.base64, 'base64')
    if (!bytes.length || bytes.length > config.limiteDocumentoBytes) throw invalido('termo vazio ou acima do limite.', 'termo_invalido')
    if (!ASSINATURAS_TERMO[termo.tipo](bytes)) throw invalido('O conteúdo do termo não corresponde ao tipo informado.', 'termo_invalido')

    const id = novoId()
    const cpfHmac = hmacCpf(chaveHmac, cpf)
    const termoSha = sha256(bytes).toString('hex')
    transacao(db, () => {
      db.prepare(`insert into autorizacoes (id, cpf_hmac, dados, escopos, concedida_em, valida_ate, termo_sha256, termo_tipo, termo, registrada_por, registrada_em)
                  values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, cpfHmac, cifrarJson(chaveCifra, { cpf, nome, finalidade, nascimento, nomeMae, ufNascimento }, `autorizacao:${id}`),
        JSON.stringify(escopos), concedidaEm, validaAte, termoSha, termo.tipo,
        cifrar(chaveCifra, bytes, `termo:${id}`), operador, config.agora())
      auditar(operador, 'autorizacao.registrada', id, { cpfHmac, escopos, validaAte, termoSha })
    })
    return publica(buscarAutorizacao(id))
  }

  function obterAutorizacao(operador, id) {
    const a = publica(buscarAutorizacao(id))
    auditar(operador, 'autorizacao.consultada', a.id)
    return a
  }

  function obterTermo(operador, id) {
    const linha = db.prepare('select id, termo, termo_tipo, termo_sha256 from autorizacoes where id = ?').get(String(id))
    if (!linha) throw naoEncontrado()
    auditar(operador, 'autorizacao.termo_baixado', linha.id)
    const extensao = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }[linha.termo_tipo]
    return { tipo: linha.termo_tipo, nome: `termo-${linha.id}.${extensao}`, sha256: linha.termo_sha256, conteudo: decifrar(chaveCifra, linha.termo, `termo:${linha.id}`) }
  }

  function revogarAutorizacao(operador, id, { eliminarAnalises } = {}) {
    if (typeof eliminarAnalises !== 'boolean') throw invalido('Informe eliminarAnalises (true ou false): decisão do controlador sobre os resultados já obtidos.')
    const a = buscarAutorizacao(id)
    if (a.revogadaEm) throw new ErroServico(409, 'ja_revogada', 'Autorização já revogada.')
    const eliminadas = transacao(db, () => {
      db.prepare('update autorizacoes set revogada_em = ?, revogada_por = ? where id = ?').run(config.agora(), operador, a.id)
      const n = eliminarAnalises ? Number(db.prepare('delete from analises where autorizacao_id = ?').run(a.id).changes) : 0
      // Sem autorização, o acompanhamento para; com eliminação, some junto.
      const monitorados = eliminarAnalises
        ? Number(db.prepare('delete from monitorados where autorizacao_id = ?').run(a.id).changes)
        : Number(db.prepare("update monitorados set situacao = 'encerrado', motivo_encerramento = 'autorizacao_revogada', encerrado_em = ? where autorizacao_id = ? and situacao = 'ativo'").run(config.agora(), a.id).changes)
      auditar(operador, 'autorizacao.revogada', a.id, { eliminarAnalises, analisesEliminadas: n, monitorados })
      return n
    })
    if (eliminadas) db.exec('pragma wal_checkpoint(truncate)')
    return { ...publica(buscarAutorizacao(a.id)), analisesEliminadas: eliminadas }
  }

  // ---------- análises ----------

  async function consultarFonte(fonte, fornecedor, pedido) {
    if (!fornecedor) return { situacao: 'sem_integracao' }
    const inicio = Date.now()
    const controle = new AbortController()
    let temporizador
    const limite = new Promise((_, falhar) => {
      temporizador = setTimeout(() => { controle.abort(); falhar(new ErroFonte('tempo_esgotado')) }, config.tempoLimitePorFonte?.[fonte] ?? config.tempoLimiteMs)
    })
    let resultado
    try {
      const resposta = await Promise.race([fornecedor.consultar({ ...pedido, idempotencia: `${pedido.idOperacao}:${fonte}`, signal: controle.signal }), limite])
      const { dados, documentos, custoCentavos } = validarResposta(fonte, resposta, config.limiteDocumentoBytes)
      resultado = { situacao: 'ok', dados, documentos, custoCentavos }
    } catch (e) {
      // Só o código do erro: mensagens de fornecedor podem conter dado pessoal.
      resultado = { situacao: 'falha', erro: controle.signal.aborted ? 'tempo_esgotado' : e instanceof ErroFonte ? e.codigo : 'erro_fornecedor' }
      if (Number.isSafeInteger(e?.custoCentavos)) resultado.custoCentavos = e.custoCentavos
    } finally {
      clearTimeout(temporizador)
    }
    resultado.fornecedor = fornecedor.nome
    resultado.duracaoMs = Date.now() - inicio
    resultado.consultadaEm = new Date(config.agora()).toISOString()
    db.prepare('insert into chamadas_fornecedor (em, fonte, fornecedor, situacao, codigo_erro, duracao_ms, custo_centavos) values (?, ?, ?, ?, ?, ?, ?)')
      .run(config.agora(), fonte, fornecedor.nome, resultado.situacao, resultado.erro ?? null, resultado.duracaoMs, resultado.custoCentavos ?? null)
    return resultado
  }

  async function executarAnalise(operador, entrada = {}) {
    const idOperacao = entrada.idOperacao
    if (typeof idOperacao !== 'string' || !/^[A-Za-z0-9_-]{8,100}$/.test(idOperacao)) {
      throw invalido('idOperacao obrigatório (8 a 100 caracteres: letras, números, _ ou -). Reenvie o mesmo valor ao repetir a chamada.')
    }
    const fontes = entrada.fontes
    if (!Array.isArray(fontes) || !fontes.length || fontes.some(f => !FONTES.includes(f)) || new Set(fontes).size !== fontes.length) {
      throw invalido(`fontes deve listar, sem repetição, itens entre: ${FONTES.join(', ')}.`)
    }
    let cenario
    if (entrada.cenario !== undefined) {
      if (config.modo !== 'demonstracao') throw invalido('cenario só é aceito em MODO=demonstracao.')
      cenario = String(entrada.cenario)
    }

    const autorizacao = buscarAutorizacao(entrada.autorizacaoId)
    if (autorizacao.situacao !== 'valida') {
      throw new ErroServico(403, `autorizacao_${autorizacao.situacao}`, `Autorização ${autorizacao.situacao}: consulta não permitida.`)
    }
    const foraDoEscopo = fontes.filter(f => !autorizacao.escopos.includes(f))
    if (foraDoEscopo.length) {
      auditar(operador, 'analise.recusada_escopo', autorizacao.id, { foraDoEscopo })
      throw new ErroServico(403, 'fora_do_escopo', `O termo não autoriza: ${foraDoEscopo.join(', ')}.`)
    }

    const ordenadas = FONTES.filter(f => fontes.includes(f))
    const existente = db.prepare('select * from analises where id_operacao = ?').get(idOperacao)
    let id
    if (existente) {
      if (existente.autorizacao_id !== autorizacao.id || existente.fontes !== JSON.stringify(ordenadas)) {
        throw new ErroServico(409, 'operacao_conflitante', 'idOperacao já usado com outra autorização ou outras fontes.')
      }
      if (existente.situacao === 'concluida') return { ...obterAnalise(operador, existente.id), reaproveitada: true }
      if (existente.situacao === 'executando') throw new ErroServico(409, 'em_andamento', 'Esta operação ainda está em execução.')
      id = existente.id // interrompida: repete com a mesma chave de idempotência
      db.prepare("update analises set situacao = 'executando' where id = ?").run(id)
    } else {
      id = novoId()
      db.prepare(`insert into analises (id, id_operacao, autorizacao_id, cpf_hmac, fontes, situacao, executada_por, criada_em, expira_em)
                  values (?, ?, ?, ?, ?, 'executando', ?, ?, ?)`).run(
        id, idOperacao, autorizacao.id, hmacCpf(chaveHmac, autorizacao._dados.cpf), JSON.stringify(ordenadas),
        operador, config.agora(), config.agora() + config.retencaoAnaliseDias * DIA)
    }

    const { cpf, nome, nascimento, nomeMae, ufNascimento } = autorizacao._dados
    const pedido = { cpf, nome, nascimento, nomeMae, ufNascimento, idOperacao, cenario }
    let porFonte
    try {
      const resultados = await Promise.all(ordenadas.map(f => consultarFonte(f, fornecedores[f], pedido)))
      porFonte = Object.fromEntries(ordenadas.map((f, i) => [f, resultados[i]]))
    } catch (e) {
      db.prepare("update analises set situacao = 'interrompida' where id = ?").run(id)
      throw e
    }

    transacao(db, () => {
      db.prepare('delete from documentos where analise_id = ?').run(id)
      const fontesGravadas = {}
      for (const [fonte, r] of Object.entries(porFonte)) {
        const docs = (r.documentos || []).map(doc => {
          const docId = novoId()
          const sha = sha256(doc.conteudo).toString('hex')
          db.prepare('insert into documentos (id, analise_id, fonte, tipo, nome, sha256, tamanho, conteudo) values (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(docId, id, fonte, doc.tipo, doc.nome, sha, doc.conteudo.length, cifrar(chaveCifra, doc.conteudo, `documento:${docId}`))
          return { id: docId, nome: doc.nome, tipo: doc.tipo, sha256: sha, tamanho: doc.conteudo.length }
        })
        const { documentos, ...semConteudo } = r
        fontesGravadas[fonte] = { ...semConteudo, documentos: docs }
      }
      const { resumo, alertas } = consolidar(fontesGravadas, nome)
      const resultado = { fontes: fontesGravadas, resumo, alertas, demonstracao: config.modo === 'demonstracao' }
      db.prepare("update analises set situacao = 'concluida', concluida_em = ?, resultado = ? where id = ?")
        .run(config.agora(), cifrarJson(chaveCifra, resultado, `analise:${id}`), id)
      auditar(operador, 'analise.executada', id, {
        autorizacaoId: autorizacao.id,
        fontes: Object.fromEntries(Object.entries(fontesGravadas).map(([f, r]) => [f, r.situacao])),
      })
    })
    return obterAnalise(operador, id, { auditarLeitura: false })
  }

  function montarAnalise(linha, comResultado) {
    const autorizacao = lerAutorizacao(db.prepare('select * from autorizacoes where id = ?').get(linha.autorizacao_id))
    const base = {
      id: linha.id,
      idOperacao: linha.id_operacao,
      autorizacaoId: linha.autorizacao_id,
      titular: autorizacao.titular,
      fontesSolicitadas: JSON.parse(linha.fontes),
      situacao: linha.situacao,
      executadaPor: linha.executada_por,
      criadaEm: new Date(linha.criada_em).toISOString(),
      concluidaEm: linha.concluida_em ? new Date(linha.concluida_em).toISOString() : null,
      expiraEm: new Date(linha.expira_em).toISOString(),
      revisao: {
        situacao: linha.revisao,
        por: linha.revisada_por,
        em: linha.revisada_em ? new Date(linha.revisada_em).toISOString() : null,
        nota: linha.revisao_nota ? decifrarJson(chaveCifra, linha.revisao_nota, `revisao:${linha.id}`) : null,
      },
    }
    if (comResultado && linha.resultado) Object.assign(base, decifrarJson(chaveCifra, linha.resultado, `analise:${linha.id}`))
    return base
  }

  function buscarLinhaAnalise(id) {
    const linha = db.prepare('select * from analises where id = ?').get(String(id))
    if (!linha) throw naoEncontrado()
    return linha
  }

  function obterAnalise(operador, id, { auditarLeitura = true } = {}) {
    const linha = buscarLinhaAnalise(id)
    if (auditarLeitura) auditar(operador, 'analise.consultada', linha.id)
    return montarAnalise(linha, true)
  }

  function listarAnalises(operador, { autorizacaoId, revisao, limite = 50 } = {}) {
    const n = Math.min(Math.max(Number(limite) || 50, 1), 200)
    const filtros = [], valores = []
    if (autorizacaoId) { filtros.push('autorizacao_id = ?'); valores.push(String(autorizacaoId)) }
    if (revisao) { filtros.push('revisao = ?'); valores.push(String(revisao)) }
    const linhas = db.prepare(`select * from analises ${filtros.length ? 'where ' + filtros.join(' and ') : ''} order by criada_em desc limit ?`).all(...valores, n)
    auditar(operador, 'analise.listada', null, { autorizacaoId: autorizacaoId ?? null, revisao: revisao ?? null, quantidade: linhas.length })
    return linhas.map(l => montarAnalise(l, false))
  }

  function obterDocumento(operador, analiseId, documentoId) {
    const linha = db.prepare('select * from documentos where id = ? and analise_id = ?').get(String(documentoId), String(analiseId))
    if (!linha) throw naoEncontrado()
    auditar(operador, 'documento.baixado', linha.id, { analiseId: linha.analise_id, fonte: linha.fonte })
    return { tipo: linha.tipo, nome: linha.nome, sha256: linha.sha256, conteudo: decifrar(chaveCifra, linha.conteudo, `documento:${linha.id}`) }
  }

  function revisarAnalise(operador, id, { decisao, nota } = {}) {
    if (!['conferida', 'contestada'].includes(decisao)) throw invalido('decisao deve ser conferida ou contestada.')
    const textoNota = textoObrigatorio(nota, 'nota', 4000)
    const linha = buscarLinhaAnalise(id)
    if (linha.situacao !== 'concluida') throw new ErroServico(409, 'nao_concluida', 'A análise ainda não foi concluída.')
    if (linha.executada_por === operador) throw new ErroServico(403, 'revisor_igual_executor', 'Quem executou a análise não pode revisá-la.')
    transacao(db, () => {
      db.prepare('update analises set revisao = ?, revisada_por = ?, revisada_em = ?, revisao_nota = ? where id = ?')
        .run(decisao, operador, config.agora(), cifrarJson(chaveCifra, textoNota, `revisao:${linha.id}`), linha.id)
      auditar(operador, 'analise.revisada', linha.id, { decisao, anterior: linha.revisao })
    })
    return obterAnalise(operador, linha.id, { auditarLeitura: false })
  }

  // ---------- direitos do titular ----------

  function cpfObrigatorio(entrada) {
    const cpf = normalizarCpf(entrada?.cpf)
    if (!cpf) throw invalido('CPF inválido.', 'cpf_invalido')
    return hmacCpf(chaveHmac, cpf)
  }

  // Tudo o que existe sobre o CPF: para responder pedido de acesso do titular.
  function dadosDoTitular(operador, entrada) {
    const cpfHmac = cpfObrigatorio(entrada)
    const autorizacoes = db.prepare('select * from autorizacoes where cpf_hmac = ? order by registrada_em').all(cpfHmac).map(l => publica(lerAutorizacao(l)))
    const analises = db.prepare('select * from analises where cpf_hmac = ? order by criada_em').all(cpfHmac).map(l => montarAnalise(l, true))
    const monitorados = db.prepare('select * from monitorados where cpf_hmac = ? order by criado_em').all(cpfHmac).map(l => montarMonitorado(l, { comEstado: true }))
    auditar(operador, 'titular.acesso', cpfHmac, { autorizacoes: autorizacoes.length, analises: analises.length, monitorados: monitorados.length })
    return { autorizacoes, analises, monitorados }
  }

  function eliminarTitular(operador, entrada) {
    const cpfHmac = cpfObrigatorio(entrada)
    const r = transacao(db, () => {
      const analises = Number(db.prepare('delete from analises where cpf_hmac = ?').run(cpfHmac).changes)
      const monitorados = Number(db.prepare('delete from monitorados where cpf_hmac = ?').run(cpfHmac).changes)
      const autorizacoes = Number(db.prepare('delete from autorizacoes where cpf_hmac = ?').run(cpfHmac).changes)
      auditar(operador, 'titular.eliminado', cpfHmac, { autorizacoes, analises, monitorados })
      return { autorizacoes, analises, monitorados }
    })
    db.exec('pragma wal_checkpoint(truncate)')
    return { eliminado: true, ...r }
  }

  // ---------- manutenção ----------

  function expurgar(operador = 'sistema') {
    const agora = config.agora()
    const limiteAutorizacao = new Intl.DateTimeFormat('sv-SE', { timeZone: fuso }).format(agora - config.retencaoAutorizacaoDias * DIA)
    const r = transacao(db, () => {
      const analises = Number(db.prepare('delete from analises where expira_em < ?').run(agora).changes)
      // Acompanhamento encerrado e novidades antigas seguem a retenção das análises.
      const limiteAnalise = agora - config.retencaoAnaliseDias * DIA
      db.prepare("delete from monitorados where situacao = 'encerrado' and encerrado_em < ?").run(limiteAnalise)
      db.prepare('delete from monitoramento_eventos where em < ?').run(limiteAnalise)
      const autorizacoes = Number(db.prepare('delete from autorizacoes where valida_ate < ? or (revogada_em is not null and revogada_em < ?)')
        .run(limiteAutorizacao, agora - config.retencaoAutorizacaoDias * DIA).changes)
      const corte = agora - config.retencaoAuditoriaDias * DIA
      const auditoria = Number(db.prepare('delete from auditoria where em < ?').run(corte).changes)
      db.prepare('delete from chamadas_fornecedor where em < ?').run(corte)
      if (analises || autorizacoes || auditoria) auditar(operador, 'expurgo', null, { analises, autorizacoes, auditoria })
      return { analises, autorizacoes, auditoria }
    })
    if (r.analises || r.autorizacoes) db.exec('pragma wal_checkpoint(truncate)')
    return r
  }

  // Uma execução derrubada no meio (queda do processo) fica "interrompida" e
  // pode ser repetida com o mesmo idOperacao, que é repassado ao fornecedor.
  function recuperarInterrompidas() {
    return Number(db.prepare("update analises set situacao = 'interrompida' where situacao = 'executando'").run().changes)
  }

  function metricas(operador, { desde } = {}) {
    if (desde !== undefined && !ehData(desde)) throw invalido('desde deve estar no formato AAAA-MM-DD.')
    const inicio = desde ? Date.parse(desde + 'T00:00:00Z') : 0
    const chamadas = db.prepare(`select fonte, fornecedor, situacao, codigo_erro, count(*) quantidade, round(avg(duracao_ms)) media_ms, max(duracao_ms) maximo_ms, sum(custo_centavos) custo_informado_centavos
      from chamadas_fornecedor where em >= ? group by fonte, fornecedor, situacao, codigo_erro order by fonte`).all(inicio)
    const analises = db.prepare(`select situacao, revisao, count(*) quantidade from analises where criada_em >= ? group by situacao, revisao`).all(inicio)
    const fontesCompletas = db.prepare(`select count(*) n from analises where criada_em >= ? and situacao = 'concluida'`).get(inicio).n
    auditar(operador, 'metricas.consultadas')
    return { desde: desde ?? null, chamadasFornecedor: chamadas.map(c => ({ ...c })), analises: analises.map(a => ({ ...a })), analisesConcluidas: fontesCompletas }
  }

  function listarAuditoria(operador, { desde, limite = 200 } = {}) {
    if (desde !== undefined && !ehData(desde)) throw invalido('desde deve estar no formato AAAA-MM-DD.')
    const n = Math.min(Math.max(Number(limite) || 200, 1), 1000)
    const linhas = db.prepare('select * from auditoria where em >= ? order by id desc limit ?').all(desde ? Date.parse(desde + 'T00:00:00Z') : 0, n)
    auditar(operador, 'auditoria.consultada')
    return linhas.map(l => ({ id: l.id, em: new Date(l.em).toISOString(), operador: l.operador, acao: l.acao, alvo: l.alvo, detalhe: l.detalhe ? JSON.parse(l.detalhe) : null }))
  }

  // ---------- processos (DataJud) ----------

  // Capa e andamentos de um processo pelo número CNJ. Não envolve CPF nem
  // titular (o DataJud não traz as partes), por isso não exige autorização;
  // toda consulta vai para a auditoria e para as métricas.
  const exigirDatajud = () => {
    if (!datajud) throw new ErroServico(503, 'datajud_desativado', 'Consulta ao DataJud desativada. Defina DATAJUD=ativado.')
  }

  // Uma chamada ao DataJud com tempo limite; registra a métrica (sem dado pessoal).
  async function chamarDatajud(cnj, fonte) {
    const inicio = Date.now()
    const controle = new AbortController()
    const temporizador = setTimeout(() => controle.abort(), config.tempoLimiteDatajudMs)
    let resultado, erro
    try {
      resultado = await datajud.consultar(cnj, { signal: controle.signal })
    } catch (e) {
      erro = controle.signal.aborted ? 'tempo_esgotado' : e instanceof ErroFonte ? e.codigo : 'erro_fornecedor'
    } finally {
      clearTimeout(temporizador)
    }
    db.prepare('insert into chamadas_fornecedor (em, fonte, fornecedor, situacao, codigo_erro, duracao_ms, custo_centavos) values (?, ?, ?, ?, ?, ?, ?)')
      .run(config.agora(), fonte, datajud.nome, erro ? 'falha' : 'ok', erro ?? null, Date.now() - inicio, null)
    return { resultado, erro }
  }

  async function consultarProcesso(operador, numero) {
    exigirDatajud()
    const cnj = analisarNumeroCnj(numero)
    if (cnj.erro) throw invalido(cnj.erro, 'numero_cnj_invalido')
    const { resultado, erro } = await chamarDatajud(cnj, 'processo')
    auditar(operador, 'processo.consultado', cnj.formatado, { tribunal: cnj.tribunal, ...(erro ? { erro } : { encontrado: resultado.encontrado }) })
    if (erro === 'tempo_esgotado') throw new ErroServico(504, 'tempo_esgotado', 'O DataJud não respondeu dentro do tempo limite.')
    if (erro === 'credencial_recusada') throw new ErroServico(502, 'datajud_chave_recusada', 'O DataJud recusou a chave pública: o CNJ pode tê-la trocado. Atualize DATAJUD_CHAVE (ver docs/API.md).')
    if (erro === 'limite_fornecedor') throw new ErroServico(503, 'datajud_ocupado', 'O DataJud limitou as consultas. Tente de novo em alguns minutos.')
    if (/^http_5\d\d$/.test(erro)) throw new ErroServico(503, 'datajud_indisponivel', `O DataJud está fora do ar ou instável (${erro}). Tente de novo mais tarde.`)
    if (erro) throw new ErroServico(502, 'datajud_falhou', `O DataJud falhou (${erro}).`)
    return resultado
  }

  // ---------- monitoramento (DataJud) ----------
  //
  // Acompanha processos do titular enquanto a autorização vale e cobre a fonte
  // "judicial". Cada verificação compara os andamentos com os da anterior e
  // registra os novos. Autorização vencida ou revogada encerra o acompanhamento
  // na verificação seguinte, sem consultar mais nada.

  const hmacNumero = digitos => hmacCpf(chaveHmac, `cnj:${digitos}`)

  function montarMonitorado(l, { comEstado = false } = {}) {
    const numero = decifrarJson(chaveCifra, l.numero, `monitorado:${l.id}:numero`)
    const m = {
      id: l.id,
      autorizacaoId: l.autorizacao_id,
      numeroCnj: numero,
      tribunal: l.tribunal,
      analiseId: l.analise_id,
      situacao: l.situacao,
      motivoEncerramento: l.motivo_encerramento,
      criadoPor: l.criado_por,
      criadoEm: new Date(l.criado_em).toISOString(),
      verificadoEm: l.verificado_em ? new Date(l.verificado_em).toISOString() : null,
      ultimoErro: l.ultimo_erro,
      totalMovimentos: l.total_movimentos,
      ultimoMovimentoEm: l.ultimo_movimento_em,
      ultimaNovidadeEm: l.ultima_novidade_em ? new Date(l.ultima_novidade_em).toISOString() : null,
    }
    if (comEstado) {
      m.estado = l.estado ? decifrarJson(chaveCifra, l.estado, `monitorado:${l.id}:estado`) : null
      m.novidades = db.prepare('select * from monitoramento_eventos where monitorado_id = ? order by id desc limit 50').all(l.id)
        .map(e => ({ em: new Date(e.em).toISOString(), novos: e.novos, movimentos: decifrarJson(chaveCifra, e.detalhe, `evento:${e.id}`) }))
    }
    return m
  }

  function buscarMonitorado(id) {
    const l = db.prepare('select * from monitorados where id = ?').get(String(id))
    if (!l) throw naoEncontrado()
    return l
  }

  // Processos de uma análise: entram sozinhos só os achados pelo CPF. Os achados
  // só pelo nome (possível homônimo) entram se o operador listar o número.
  function numerosDaAnalise(analiseId, autorizacaoId) {
    const linha = buscarLinhaAnalise(analiseId)
    if (linha.autorizacao_id !== autorizacaoId) throw invalido('A análise informada é de outra autorização.', 'analise_de_outra_autorizacao')
    if (linha.situacao !== 'concluida' || !linha.resultado) throw new ErroServico(409, 'nao_concluida', 'A análise ainda não foi concluída.')
    const r = decifrarJson(chaveCifra, linha.resultado, `analise:${linha.id}`)
    const judicial = r.fontes?.judicial
    if (judicial?.situacao !== 'ok') return []
    return judicial.dados.processos.filter(p => (p.identificadoPor ?? 'cpf') === 'cpf').map(p => p.numeroCnj)
  }

  function incluirMonitoramento(operador, autorizacaoId, entrada = {}) {
    exigirDatajud()
    const autorizacao = buscarAutorizacao(autorizacaoId)
    if (autorizacao.situacao !== 'valida') throw new ErroServico(403, `autorizacao_${autorizacao.situacao}`, `Autorização ${autorizacao.situacao}: monitoramento não permitido.`)
    if (!autorizacao.escopos.includes('judicial')) throw new ErroServico(403, 'fora_do_escopo', 'O termo não autoriza: judicial.')
    const { numeros = [], analiseId } = entrada
    if (!Array.isArray(numeros) || numeros.length > 100) throw invalido('numeros deve ser uma lista de até 100 números CNJ.')
    if (!numeros.length && !analiseId) throw invalido('Informe numeros, analiseId ou os dois.')
    const candidatos = [...numeros, ...(analiseId ? numerosDaAnalise(String(analiseId), autorizacao.id) : [])]
    const validos = new Map(), recusados = []
    for (const n of candidatos) {
      const cnj = analisarNumeroCnj(n)
      if (cnj.erro) recusados.push({ numero: String(n).slice(0, 40), motivo: cnj.erro })
      else validos.set(cnj.digitos, cnj)
    }
    const ativos = db.prepare("select count(*) n from monitorados where autorizacao_id = ? and situacao = 'ativo'").get(autorizacao.id).n
    const cpfHmac = hmacCpf(chaveHmac, autorizacao._dados.cpf)
    const incluidos = [], jaMonitorados = []
    transacao(db, () => {
      for (const cnj of validos.values()) {
        const nh = hmacNumero(cnj.digitos)
        const existente = db.prepare('select * from monitorados where autorizacao_id = ? and numero_hmac = ?').get(autorizacao.id, nh)
        if (existente?.situacao === 'ativo') { jaMonitorados.push(existente.id); continue }
        if (ativos + incluidos.length >= config.monitoramento.maxPorAutorizacao) {
          recusados.push({ numero: cnj.formatado, motivo: `Limite de ${config.monitoramento.maxPorAutorizacao} processos monitorados por autorização.` })
          continue
        }
        if (existente) {
          db.prepare("update monitorados set situacao = 'ativo', motivo_encerramento = null, encerrado_em = null where id = ?").run(existente.id)
          incluidos.push(existente.id)
          continue
        }
        const id = novoId()
        db.prepare(`insert into monitorados (id, autorizacao_id, cpf_hmac, numero_hmac, numero, tribunal, analise_id, situacao, criado_por, criado_em)
                    values (?, ?, ?, ?, ?, ?, ?, 'ativo', ?, ?)`).run(
          id, autorizacao.id, cpfHmac, nh, cifrarJson(chaveCifra, cnj.formatado, `monitorado:${id}:numero`), cnj.tribunal,
          analiseId ? String(analiseId) : null, operador, config.agora())
        incluidos.push(id)
      }
      auditar(operador, 'monitoramento.incluido', autorizacao.id, { incluidos: incluidos.length, jaMonitorados: jaMonitorados.length, recusados: recusados.length, analiseId: analiseId ?? null })
    })
    const ler = ids => ids.map(id => montarMonitorado(buscarMonitorado(id)))
    return { incluidos: ler(incluidos), jaMonitorados: ler(jaMonitorados), recusados }
  }

  function listarMonitoramento(operador, { autorizacaoId, situacao, limite = 100 } = {}) {
    if (situacao !== undefined && !['ativo', 'encerrado'].includes(situacao)) throw invalido('situacao deve ser ativo ou encerrado.')
    const n = Math.min(Math.max(Number(limite) || 100, 1), 500)
    const filtros = [], valores = []
    if (autorizacaoId) { filtros.push('autorizacao_id = ?'); valores.push(String(autorizacaoId)) }
    if (situacao) { filtros.push('situacao = ?'); valores.push(situacao) }
    const linhas = db.prepare(`select * from monitorados ${filtros.length ? 'where ' + filtros.join(' and ') : ''}
      order by coalesce(ultima_novidade_em, 0) desc, criado_em desc limit ?`).all(...valores, n)
    auditar(operador, 'monitoramento.listado', null, { autorizacaoId: autorizacaoId ?? null, quantidade: linhas.length })
    return linhas.map(l => montarMonitorado(l))
  }

  function obterMonitorado(operador, id) {
    const l = buscarMonitorado(id)
    auditar(operador, 'monitoramento.consultado', l.id)
    return montarMonitorado(l, { comEstado: true })
  }

  function encerrarMonitorado(operador, id) {
    const l = buscarMonitorado(id)
    if (l.situacao === 'encerrado') throw new ErroServico(409, 'ja_encerrado', 'Monitoramento já encerrado.')
    db.prepare("update monitorados set situacao = 'encerrado', motivo_encerramento = 'pedido_do_operador', encerrado_em = ? where id = ?").run(config.agora(), l.id)
    auditar(operador, 'monitoramento.encerrado', l.id, { motivo: 'pedido_do_operador' })
    return montarMonitorado(buscarMonitorado(l.id))
  }

  // Resumo guardado a cada verificação: capa e os 20 andamentos mais recentes de cada grau.
  const resumoDatajud = r => ({
    encontrado: r.encontrado,
    registros: r.registros.map(g => ({
      grau: g.grau, classe: g.classe?.nome ?? null, orgaoJulgador: g.orgaoJulgador?.nome ?? null,
      dataAjuizamento: g.dataAjuizamento, atualizadoEm: g.atualizadoEm, totalMovimentos: g.totalMovimentos,
      movimentos: g.movimentos.slice(0, 20),
    })),
  })

  let verificando = false
  async function verificarMonitoramento(operador = 'sistema', { limite } = {}) {
    exigirDatajud()
    if (verificando) throw new ErroServico(409, 'verificacao_em_andamento', 'Já existe uma verificação em andamento.')
    verificando = true
    const lote = Math.min(Math.max(Number(limite) || config.monitoramento.lote, 1), 500)
    const corte = config.agora() - config.monitoramento.intervaloHoras * 3_600_000
    const r = { verificados: 0, comNovidade: 0, falhas: 0, encerrados: 0, interrompidaPorLimite: false }
    try {
      const fila = db.prepare(`select * from monitorados where situacao = 'ativo' and (verificado_em is null or verificado_em <= ?)
        order by coalesce(verificado_em, 0), criado_em limit ?`).all(corte, lote)
      for (const l of fila) {
        const autorizacao = buscarAutorizacao(l.autorizacao_id)
        if (autorizacao.situacao !== 'valida' || !autorizacao.escopos.includes('judicial')) {
          const motivo = autorizacao.situacao !== 'valida' ? `autorizacao_${autorizacao.situacao}` : 'fora_do_escopo'
          db.prepare("update monitorados set situacao = 'encerrado', motivo_encerramento = ?, encerrado_em = ? where id = ?").run(motivo, config.agora(), l.id)
          r.encerrados++
          continue
        }
        const cnj = analisarNumeroCnj(decifrarJson(chaveCifra, l.numero, `monitorado:${l.id}:numero`))
        const { resultado, erro } = await chamarDatajud(cnj, 'monitoramento')
        if (erro) {
          r.falhas++
          db.prepare('update monitorados set verificado_em = ?, ultimo_erro = ? where id = ?').run(config.agora(), erro, l.id)
          // Limite do DataJud: parar o ciclo em vez de insistir; o resto fica para o próximo.
          if (erro === 'limite_fornecedor') { r.interrompidaPorLimite = true; break }
          continue
        }
        r.verificados++
        const todos = resultado.registros.flatMap(g => g.movimentos.map(m => ({ ...m, grau: g.grau })))
        const maisRecente = todos.reduce((a, m) => (m.data && m.data > a ? m.data : a), '') || null
        const total = resultado.registros.reduce((a, g) => a + g.totalMovimentos, 0)
        // Primeira verificação só registra a linha de base.
        const novos = l.estado === null ? []
          : todos.filter(m => m.data && (!l.ultimo_movimento_em || m.data > l.ultimo_movimento_em)).sort((a, b) => b.data.localeCompare(a.data)).slice(0, 100)
        transacao(db, () => {
          if (novos.length) {
            const ev = db.prepare('insert into monitoramento_eventos (monitorado_id, em, novos, detalhe) values (?, ?, ?, ?)').run(l.id, config.agora(), novos.length, Buffer.alloc(0))
            const evId = Number(ev.lastInsertRowid)
            db.prepare('update monitoramento_eventos set detalhe = ? where id = ?').run(cifrarJson(chaveCifra, novos, `evento:${evId}`), evId)
          }
          db.prepare(`update monitorados set verificado_em = ?, ultimo_erro = null, total_movimentos = ?, ultimo_movimento_em = ?,
              ultima_novidade_em = coalesce(?, ultima_novidade_em), estado = ? where id = ?`).run(
            config.agora(), total, maisRecente ?? l.ultimo_movimento_em, novos.length ? config.agora() : null,
            cifrarJson(chaveCifra, resumoDatajud(resultado), `monitorado:${l.id}:estado`), l.id)
        })
        if (novos.length) r.comNovidade++
      }
      const pendentes = db.prepare("select count(*) n from monitorados where situacao = 'ativo' and (verificado_em is null or verificado_em <= ?)").get(corte).n
      auditar(operador, 'monitoramento.verificado', null, { ...r, pendentes })
      return { ...r, pendentes }
    } finally {
      verificando = false
    }
  }

  function situacaoFontes() {
    return Object.fromEntries(FONTES.map(f => [f, fornecedores[f] ? fornecedores[f].nome : 'sem_integracao']))
  }

  return {
    registrarAutorizacao, obterAutorizacao, obterTermo, revogarAutorizacao,
    executarAnalise, obterAnalise, listarAnalises, obterDocumento, revisarAnalise,
    dadosDoTitular, eliminarTitular, expurgar, recuperarInterrompidas, metricas, listarAuditoria, situacaoFontes,
    consultarProcesso,
    incluirMonitoramento, listarMonitoramento, obterMonitorado, encerrarMonitorado, verificarMonitoramento,
  }
}

module.exports = { criarServico, ErroServico }
