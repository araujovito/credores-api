'use strict'
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { FONTES } = require('./config')
const { normalizarCpf, mascararCpf } = require('./cpf')
const { cifrar, decifrar, cifrarJson, decifrarJson, hmacCpf, sha256 } = require('./cripto')
const { transacao } = require('./banco')
const { validarResposta, ErroFonte } = require('./fornecedores/contrato')
const { consolidar } = require('./consolidar')
const { criarDatajud, analisarNumeroCnj, numeroCnjValido, resumirProcesso } = require('./datajud')
const { criarDjen } = require('./djen')
const { avaliarIdentidades, soDigitos } = require('./identidade')
const { resumirProcessoEmTexto } = require('./resumo-processo')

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

// Valor vindo do pedido só é tratado como texto se for texto ou número (objeto com toString adulterado não derruba a rota).
const soTexto = v => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')

function criarServico({ db, config, fornecedores, datajud = criarDatajud(config.env), djen = config.publicacoes?.ativo || config.identidadeDjen ? criarDjen(config.env) : null }) {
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
      processosDeclarados: dados.processosDeclarados ?? [],
      escopos: jsonOu(linha.escopos, []),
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
    const linha = db.prepare('select * from autorizacoes where id = ?').get(soTexto(id))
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
    const ufNascimento = entrada.ufNascimento == null ? null : soTexto(entrada.ufNascimento).toUpperCase()
    if (ufNascimento !== null && !/^[A-Z]{2}$/.test(ufNascimento)) throw invalido('ufNascimento deve ter 2 letras (ex.: RJ).')

    // Processos que o próprio titular declara no termo (opcional): confirmam a
    // identidade dos que baterem, entram na análise mesmo que nenhuma busca os
    // ache, e destacam o que aparecer fora da lista.
    const brutos = entrada.processosDeclarados ?? []
    if (!Array.isArray(brutos) || brutos.length > 50) throw invalido('processosDeclarados deve ser uma lista de até 50 números CNJ.')
    const processosDeclarados = [...new Set(brutos.map(n => {
      // Só formato e dígito verificador: o titular pode declarar processo de tribunal que o DataJud não cobre (STF).
      const cnj = numeroCnjValido(n)
      if (!cnj) throw invalido('processosDeclarados: cada item deve ser um número CNJ de 20 dígitos com dígito verificador correto.', 'numero_invalido')
      return cnj.formatado
    }))]

    const escopos = entrada.escopos
    if (!Array.isArray(escopos) || !escopos.length || escopos.some(e => !FONTES.includes(e)) || new Set(escopos).size !== escopos.length) {
      throw invalido(`escopos deve listar fontes autorizadas, sem repetição, entre: ${FONTES.join(', ')}.`)
    }
    const { concedidaEm, validaAte } = entrada
    if (!ehData(concedidaEm) || !ehData(validaAte)) throw invalido('concedidaEm e validaAte devem estar no formato AAAA-MM-DD.')
    if (concedidaEm > hoje()) throw invalido('concedidaEm não pode estar no futuro.')
    if (validaAte < concedidaEm || validaAte < hoje()) throw invalido('validaAte deve ser hoje ou depois, e não antes de concedidaEm.')

    const termo = entrada.termo
    if (!termo || typeof termo.tipo !== 'string' || !Object.hasOwn(ASSINATURAS_TERMO, termo.tipo) || typeof termo.base64 !== 'string') {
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
        id, cpfHmac, cifrarJson(chaveCifra, { cpf, nome, finalidade, nascimento, nomeMae, ufNascimento, processosDeclarados }, `autorizacao:${id}`),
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
    const linha = db.prepare('select id, termo, termo_tipo, termo_sha256 from autorizacoes where id = ?').get(soTexto(id))
    if (!linha) throw naoEncontrado()
    auditar(operador, 'autorizacao.termo_baixado', linha.id)
    const extensao = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg' }[linha.termo_tipo]
    return { tipo: linha.termo_tipo, nome: `termo-${linha.id}.${extensao}`, sha256: linha.termo_sha256, conteudo: decifrar(chaveCifra, linha.termo, `termo:${linha.id}`) }
  }

  function revogarAutorizacao(operador, id, { eliminarAnalises } = {}) {
    if (typeof eliminarAnalises !== 'boolean') throw invalido('Informe eliminarAnalises (true ou false): decisão do controlador sobre os resultados já obtidos.')
    const a = buscarAutorizacao(id)
    if (a.revogadaEm) throw new ErroServico(409, 'ja_revogada', 'Autorização já revogada.')
    let apagouMonitorados = false
    const eliminadas = transacao(db, () => {
      db.prepare('update autorizacoes set revogada_em = ?, revogada_por = ? where id = ?').run(config.agora(), operador, a.id)
      const n = eliminarAnalises ? Number(db.prepare('delete from analises where autorizacao_id = ?').run(a.id).changes) : 0
      // Sem autorização, o acompanhamento para; com eliminação, some junto.
      const monitorados = eliminarAnalises
        ? Number(db.prepare('delete from monitorados where autorizacao_id = ?').run(a.id).changes)
        : Number(db.prepare("update monitorados set situacao = 'encerrado', motivo_encerramento = 'autorizacao_revogada', encerrado_em = ? where autorizacao_id = ? and situacao = 'ativo'").run(config.agora(), a.id).changes)
      // Eliminação pedida e nenhuma outra autorização vigente do titular: a lembrança dos descartes sai junto.
      if (eliminarAnalises) {
        const cpfHmac = hmacCpf(chaveHmac, a._dados.cpf)
        if (!db.prepare('select 1 from autorizacoes where cpf_hmac = ? and revogada_em is null and valida_ate >= ?').get(cpfHmac, hoje())) db.prepare('delete from homonimos_descartados where cpf_hmac = ?').run(cpfHmac)
      }
      auditar(operador, 'autorizacao.revogada', a.id, { eliminarAnalises, analisesEliminadas: n, monitorados })
      if (eliminarAnalises && monitorados) apagouMonitorados = true
      return n
    })
    if (eliminadas || apagouMonitorados) db.exec('pragma wal_checkpoint(truncate)')
    if (eliminadas) limparRelatorios()
    return { ...publica(buscarAutorizacao(a.id)), analisesEliminadas: eliminadas }
  }

  // ---------- análises ----------

  async function consultarFonte(fonte, fornecedor, pedido) {
    if (!fornecedor) return { situacao: 'sem_integracao' }
    const inicio = Date.now()
    const controle = new AbortController()
    const limiteMs = config.tempoLimitePorFonte?.[fonte] ?? config.tempoLimiteMs
    // No limite, o sinal avisa o fornecedor; ele ainda tem uma folga curta para
    // devolver o que já obteve (resultado parcial e custo já cobrado). Só depois
    // da folga a consulta é dada por perdida.
    const folgaMs = Math.min(2000, Math.ceil(limiteMs / 2))
    let avisar, desistir
    const limite = new Promise((_, falhar) => {
      avisar = setTimeout(() => controle.abort(), limiteMs)
      desistir = setTimeout(() => falhar(new ErroFonte('tempo_esgotado')), limiteMs + folgaMs)
    })
    let resultado, custoInformado
    try {
      const resposta = await Promise.race([fornecedor.consultar({ ...pedido, limiteMs, idempotencia: `${pedido.idOperacao}:${fonte}`, signal: controle.signal }), limite])
      if (Number.isSafeInteger(resposta?.custoCentavos)) custoInformado = resposta.custoCentavos
      const { dados, documentos, custoCentavos } = validarResposta(fonte, resposta, config.limiteDocumentoBytes)
      resultado = { situacao: 'ok', dados, documentos, custoCentavos }
    } catch (e) {
      // Só o código do erro: mensagens de fornecedor podem conter dado pessoal.
      resultado = { situacao: 'falha', erro: e instanceof ErroFonte ? e.codigo : controle.signal.aborted ? 'tempo_esgotado' : 'erro_fornecedor' }
      const custo = Number.isSafeInteger(e?.custoCentavos) ? e.custoCentavos : custoInformado
      if (Number.isSafeInteger(custo)) resultado.custoCentavos = custo
    } finally {
      clearTimeout(avisar); clearTimeout(desistir)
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
      cenario = soTexto(entrada.cenario)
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
    // Cada análise nova é consulta paga e nova consulta sobre a pessoa: há um teto diário por autorização.
    // Contam também as interrompidas (as consultas pagas saíram); repetir com o mesmo idOperacao não conta de novo.
    if (!existente) {
      const hojeN = db.prepare('select count(*) n from analises where autorizacao_id = ? and criada_em >= ?').get(autorizacao.id, config.agora() - DIA).n
      if (hojeN >= config.maxAnalisesPorAutorizacaoDia) {
        auditar(operador, 'analise.recusada_limite', autorizacao.id, { emVinteQuatroHoras: hojeN })
        throw new ErroServico(429, 'limite_de_analises', `Limite de ${config.maxAnalisesPorAutorizacaoDia} análises por autorização em 24 h atingido.`)
      }
    }
    let id
    if (existente) {
      if (existente.autorizacao_id !== autorizacao.id || existente.fontes !== JSON.stringify(ordenadas)) {
        throw new ErroServico(409, 'operacao_conflitante', 'idOperacao já usado com outra autorização ou outras fontes.')
      }
      if (existente.situacao === 'concluida') return { ...obterAnalise(operador, existente.id), reaproveitada: true }
      if (existente.situacao === 'executando') throw new ErroServico(409, 'em_andamento', 'Esta operação ainda está em execução.')
      id = existente.id // interrompida: repete com a mesma chave de idempotência
      db.prepare("update analises set situacao = 'executando', reexecutada_por = ? where id = ?").run(operador.toLowerCase() === existente.executada_por.toLowerCase() ? existente.reexecutada_por : operador, id)
    } else {
      id = novoId()
      db.prepare(`insert into analises (id, id_operacao, autorizacao_id, cpf_hmac, fontes, situacao, executada_por, criada_em, expira_em)
                  values (?, ?, ?, ?, ?, 'executando', ?, ?, ?)`).run(
        id, idOperacao, autorizacao.id, hmacCpf(chaveHmac, autorizacao._dados.cpf), JSON.stringify(ordenadas),
        operador, config.agora(), config.agora() + config.retencaoAnaliseDias * DIA)
    }

    const { cpf, nome, nascimento, nomeMae, ufNascimento } = autorizacao._dados
    const pedido = { cpf, nome, nascimento, nomeMae, ufNascimento, idOperacao, cenario }
    let porFonte, descartada = false
    try {
      // A busca de processos pelo nome usa também o nome oficial da Receita:
      // por isso, quando as duas fontes foram pedidas, "judicial" espera "cadastro".
      const tarefas = {}
      if (ordenadas.includes('cadastro') && ordenadas.includes('judicial') && fornecedores.judicial) {
        tarefas.cadastro = consultarFonte('cadastro', fornecedores.cadastro, pedido)
        tarefas.judicial = tarefas.cadastro.then(c => consultarFonte('judicial', fornecedores.judicial,
          { ...pedido, nomes: [nome, ...(c.situacao === 'ok' && typeof c.dados?.nome === 'string' ? [c.dados.nome] : [])] }))
      }
      const resultados = await Promise.all(ordenadas.map(f => tarefas[f] ?? consultarFonte(f, fornecedores[f], pedido)))
      porFonte = Object.fromEntries(ordenadas.map((f, i) => [f, resultados[i]]))
    } catch (e) {
      db.prepare("update analises set situacao = 'interrompida' where id = ?").run(id)
      throw e
    }

    try { transacao(db, () => {
      // As consultas levam até minutos: nesse meio-tempo a autorização pode ter
      // sido revogada ou o titular eliminado. Nesse caso nada é gravado.
      const aindaExiste = db.prepare('select 1 from analises where id = ?').get(id)
      const vigente = aindaExiste && db.prepare('select revogada_em, valida_ate from autorizacoes where id = ?').get(autorizacao.id)
      if (!vigente || vigente.revogada_em || vigente.valida_ate < hoje()) {
        if (aindaExiste) db.prepare('delete from analises where id = ?').run(id)
        auditar(operador, 'analise.descartada', id, { autorizacaoId: autorizacao.id, motivo: !aindaExiste ? 'eliminada' : vigente?.revogada_em ? 'autorizacao_revogada' : 'autorizacao_vencida' })
        descartada = true
        return
      }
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
      // Processo já conferido e descartado como de homônimo deste titular não volta.
      let jaDescartados = 0
      if (fontesGravadas.judicial?.situacao === 'ok') {
        const cpfH = hmacCpf(chaveHmac, cpf)
        const lembrados = new Set(db.prepare('select numero_hmac from homonimos_descartados where cpf_hmac = ?').all(cpfH).map(l => l.numero_hmac))
        if (lembrados.size) {
          const todos = fontesGravadas.judicial.dados.processos
          // Declarado pelo titular ou achado também pelo CPF: é dele; a lembrança estava errada e é apagada.
          const certos = new Set([...(autorizacao._dados.processosDeclarados ?? []), ...todos.filter(p => (p.identificadoPor ?? 'cpf') !== 'nome').map(p => p.numeroCnj)].map(soDigitos))
          for (const d of certos) if (lembrados.delete(hmacNumero(d))) db.prepare('delete from homonimos_descartados where cpf_hmac = ? and numero_hmac = ?').run(cpfH, hmacNumero(d))
          const ficam = todos.filter(p => p.identificadoPor !== 'nome' || !lembrados.has(hmacNumero(soDigitos(p.numeroCnj))))
          jaDescartados = new Set(todos.filter(p => !ficam.includes(p)).map(p => soDigitos(p.numeroCnj))).size
          if (jaDescartados) fontesGravadas.judicial = { ...fontesGravadas.judicial, dados: { ...fontesGravadas.judicial.dados, processos: ficam } }
        }
      }
      // Declarados pelo titular que nenhuma busca achou entram pela declaração:
      // ganham andamentos e publicações como os demais.
      const declarados = autorizacao._dados.processosDeclarados ?? []
      if (fontesGravadas.judicial?.situacao === 'ok' && declarados.length) {
        const achados = new Set(fontesGravadas.judicial.dados.processos.map(p => soDigitos(p.numeroCnj)))
        const extras = declarados.filter(n => !achados.has(soDigitos(n))).map(n => ({ numeroCnj: n, tribunal: analisarNumeroCnj(n).tribunal ?? 'Fora do DataJud', polo: 'Não informado', situacao: 'Não informada', identificadoPor: 'declaracao', origens: ['declaracao'] }))
        if (extras.length) fontesGravadas.judicial = { ...fontesGravadas.judicial, dados: { ...fontesGravadas.judicial.dados, processos: [...fontesGravadas.judicial.dados.processos, ...extras] } }
      }
      const { resumo, alertas } = consolidar(fontesGravadas, nome)
      // Fonte judicial pedida e sem resultado: os processos declarados ficaram sem análise, e isso precisa aparecer.
      if (declarados.length && fontesGravadas.judicial && fontesGravadas.judicial.situacao !== 'ok') {
        alertas.push({ fonte: 'judicial', codigo: 'declarados_nao_analisados', mensagem: `${declarados.length} processo(s) declarado(s) pelo titular não foram analisados porque a consulta judicial não respondeu: repetir a análise.` })
      }
      const resultado = comIdentidades(id, { fontes: fontesGravadas, resumo, alertas, demonstracao: config.modo === 'demonstracao', ...(jaDescartados ? { homonimosDescartados: jaDescartados } : {}) })
      db.prepare("update analises set situacao = 'concluida', concluida_em = ?, resultado = ? where id = ?")
        .run(config.agora(), cifrarJson(chaveCifra, resultado, `analise:${id}`), id)
      auditar(operador, 'analise.executada', id, {
        autorizacaoId: autorizacao.id,
        fontes: Object.fromEntries(Object.entries(fontesGravadas).map(([f, r]) => [f, r.situacao])),
      })
    }) } catch (e) {
      // Falha ao consolidar ou gravar: a análise não pode ficar presa em "executando".
      try { db.prepare("update analises set situacao = 'interrompida' where id = ? and situacao = 'executando'").run(id) } catch { /* banco fechado */ }
      throw e
    }
    if (descartada) throw new ErroServico(409, 'analise_descartada', 'A autorização foi revogada, venceu ou o titular foi eliminado durante a consulta: o resultado foi descartado.')
    iniciarAndamentos(id)
    return obterAnalise(operador, id, { auditarLeitura: false })
  }

  // ---------- andamentos dos processos da análise (DataJud, em segundo plano) ----------
  //
  // O DataJud leva de 15 a 50 s por processo: a análise sai na hora com
  // andamentos.situacao = 'pendente' e é completada depois, um processo de
  // cada vez. Chamadas de segundo plano (aqui e no monitoramento) passam por
  // uma fila única, para não disputar o limite de requisições do DataJud.

  let filaSegundoPlano = Promise.resolve()
  const emSegundoPlano = fn => {
    const r = filaSegundoPlano.then(fn)
    filaSegundoPlano = r.catch(() => {})
    return r
  }
  const pendentes = new Set()
  // Para testes e encerramento limpo: espera o que estiver rodando.
  const aguardarSegundoPlano = async () => { while (pendentes.size) await Promise.allSettled([...pendentes]) }

  // Processos confirmados como do titular em alguma análise dele (CPF na origem ou no texto, declarado, conferido).
  const cacheConfirmados = new Map()
  function confirmadosDoTitular(cpfHmac) {
    // número → 1 (CPF na origem ou no texto, declarado) ou 2 (só conferência manual, que pode ser desfeita).
    const confirmados = new Map()
    const linhas = db.prepare('select id, resultado from analises where cpf_hmac = ? and resultado is not null').all(cpfHmac)
    // Análise eliminada ou expirada não deixa a lista de números em memória.
    if (cacheConfirmados.size > 200) { const vivas = new Set(db.prepare('select id from analises').all().map(x => x.id)); for (const k of cacheConfirmados.keys()) if (!vivas.has(k)) cacheConfirmados.delete(k) }
    for (const o of linhas) {
      try {
        // Cada gravação do resultado gera um bloco cifrado diferente: o começo dele serve de chave para não
        // decifrar e reavaliar de novo uma análise que não mudou.
        const marca = `${o.resultado.length}:${Buffer.from(o.resultado.subarray(0, 48)).toString('base64')}`
        let doCache = cacheConfirmados.get(o.id)
        if (doCache?.marca !== marca) {
          const r = decifrarJson(chaveCifra, o.resultado, `analise:${o.id}`)
          const lista = []
          if (r.fontes?.judicial?.situacao === 'ok') {
            const t = titularDaAnalise(o.id, r)
            const la = avaliarIdentidades(r.fontes.judicial.dados.processos, r.andamentos?.processos, r.identidades, t.nomes, t.declarados)
            for (const [n, v] of Object.entries(la)) if (v.conclusao === 'confirmado') lista.push([soDigitos(n), ['identificado_por_cpf', 'declarado_pelo_titular', 'cpf_no_texto'].some(s => v.sinais.includes(s)) ? 1 : 2])
          }
          if (cacheConfirmados.size >= 2000) cacheConfirmados.clear()
          doCache = { marca, lista }
          cacheConfirmados.set(o.id, doCache)
        }
        for (const [d, nivel] of doCache.lista) if (confirmados.get(d) !== 1) confirmados.set(d, nivel)
      } catch { /* análise ilegível não confirma nada */ }
    }
    return confirmados
  }
  // A confirmação é copiada para o acompanhamento, que dura mais que a análise.
  function sincronizarConfirmados(cpfHmac) {
    try {
      const pendentes = db.prepare('select id, numero from monitorados where cpf_hmac = ? and confirmado = 0').all(cpfHmac)
      if (!pendentes.length) return
      const confirmados = confirmadosDoTitular(cpfHmac)
      for (const m of pendentes) { const nivel = confirmados.get(soDigitos(decifrarJson(chaveCifra, m.numero, `monitorado:${m.id}:numero`))); if (nivel) db.prepare('update monitorados set confirmado = ? where id = ?').run(nivel, m.id) }
    } catch { /* banco fechado */ }
  }

  function gravarAndamentos(id, andamentos) {
    const gravou = gravarAndamentosNoBanco(id, andamentos)
    const dono = gravou && db.prepare('select cpf_hmac from analises where id = ?').get(id)
    if (dono) sincronizarConfirmados(dono.cpf_hmac)
    return gravou
  }
  function gravarAndamentosNoBanco(id, andamentos) {
    return transacao(db, () => {
      const linha = db.prepare('select resultado from analises where id = ?').get(id)
      if (!linha?.resultado) return false // análise eliminada no meio do caminho: nada a gravar
      const r = decifrarJson(chaveCifra, linha.resultado, `analise:${id}`)
      // Um processo descartado como homônimo durante a busca não volta pelos andamentos.
      const naAnalise = new Set((r.fontes?.judicial?.dados?.processos ?? []).map(p => soDigitos(p.numeroCnj)))
      const processos = Object.fromEntries(Object.entries(andamentos.processos ?? {}).filter(([n]) => naAnalise.has(soDigitos(n))))
      const numeros = [...new Set((r.fontes?.judicial?.dados?.processos ?? []).map(p => analisarNumeroCnj(p.numeroCnj)).filter(c => !c.erro).map(c => c.formatado))]
      const final = { ...andamentos, processos, total: numeros.length, resumo: resumoAndamentos(processos, numeros),
        situacao: ['concluido', 'parcial'].includes(andamentos.situacao) ? situacaoAndamentos(processos, numeros) : andamentos.situacao }
      db.prepare('update analises set resultado = ? where id = ?').run(cifrarJson(chaveCifra, comIdentidades(id, { ...r, andamentos: final }), `analise:${id}`), id)
      return true
    })
  }

  // Grafias do titular para comparar nomes: a do termo e a oficial da Receita.
  function titularDaAnalise(id, r) {
    const a = db.prepare('select a.id, a.dados from analises n join autorizacoes a on a.id = n.autorizacao_id where n.id = ?').get(id)
    const dados = decifrarJson(chaveCifra, a.dados, `autorizacao:${a.id}`)
    const oficial = r?.fontes?.cadastro?.situacao === 'ok' ? r.fontes.cadastro.dados?.nome : null
    return { cpf: dados.cpf, nome: dados.nome, nomes: [dados.nome, oficial].filter(Boolean), declarados: dados.processosDeclarados?.length ? dados.processosDeclarados : null }
  }

  // Reavalia a identidade de cada processo (src/identidade.js) com o que há no
  // resultado e refaz resumo e alertas: um processo confirmado deixa de pedir
  // conferência; um provável homônimo ganha alerta próprio.
  // Conta processos (pelos dígitos do número). O mesmo processo em dois polos conta nos dois; identidade a
  // conferir vem da avaliação de identidade (vale também para quem ainda não tem andamentos); o lado do
  // desfecho só é somado em processo confirmado como do titular.
  function panoramaDosProcessos(lista, enriquecidos, identidades) {
    const porDigitos = objeto => new Map(Object.entries(objeto ?? {}).map(([n, v]) => [soDigitos(n), v]))
    const dados = porDigitos(enriquecidos), ident = porDigitos(identidades)
    const polos = new Map()
    for (const x of lista) { const d = soDigitos(x.numeroCnj); polos.set(d, (polos.get(d) ?? new Set()).add(x.polo)) }
    const p = { total: polos.size, comoAutor: 0, comoReu: 0, emOutraPosicao: 0, emAndamento: 0, encerrados: 0, semSituacao: 0, identidadeAConferir: 0, desfechos: {}, contraOTitular: 0, aFavorDoTitular: 0, desfechosEmNaoConfirmados: 0 }
    for (const [d, meus] of polos) {
      const v = dados.get(d) ?? {}
      if (meus.has('Autor')) p.comoAutor++
      if (meus.has('Réu')) p.comoReu++
      if (!meus.has('Autor') && !meus.has('Réu')) p.emOutraPosicao++
      if (v.situacao === 'ativo') p.emAndamento++; else if (v.situacao === 'encerrado') p.encerrados++; else p.semSituacao++
      const confirmado = ident.get(d)?.conclusao === 'confirmado'
      if (!confirmado) p.identidadeAConferir++
      const des = v.resumo?.desfecho
      if (des) {
        p.desfechos[des.tipo] = (p.desfechos[des.tipo] ?? 0) + 1
        if (!confirmado) p.desfechosEmNaoConfirmados++
        else if (des.paraOTitular === 'desfavoravel') p.contraOTitular++
        else if (des.paraOTitular === 'favoravel') p.aFavorDoTitular++
      }
    }
    const n = (q, um, varios) => `${q} ${q === 1 ? um : varios}`
    const frases = [`${n(p.total, 'processo', 'processos')}: ${p.comoReu} como réu, ${p.comoAutor} como autor${p.emOutraPosicao ? `, ${p.emOutraPosicao} em outra posição` : ''}`,
      `${p.emAndamento} em andamento, ${n(p.encerrados, 'encerrado', 'encerrados')}${p.semSituacao ? `, ${p.semSituacao} sem situação estimada` : ''}`]
    if (p.contraOTitular || p.aFavorDoTitular) frases.push(`desfecho estimado contra o titular em ${p.contraOTitular} e a favor em ${p.aFavorDoTitular}`)
    if (p.desfechosEmNaoConfirmados) frases.push(`${n(p.desfechosEmNaoConfirmados, 'desfecho', 'desfechos')} em processo ainda não confirmado como do titular (fora da conta acima)`)
    if (p.identidadeAConferir) frases.push(`${p.identidadeAConferir} com identidade ainda a conferir (podem ser de homônimo)`)
    return { ...p, texto: p.total ? frases.join('; ') + '.' : 'Nenhum processo encontrado nas buscas feitas.' }
  }

  function comIdentidades(id, r) {
    if (r.fontes?.judicial?.situacao !== 'ok') return r
    const titular = titularDaAnalise(id, r)
    const identidades = avaliarIdentidades(r.fontes.judicial.dados.processos, r.andamentos?.processos, r.identidades, titular.nomes, titular.declarados)
    const porDigitos = new Map(Object.entries(identidades).map(([n, v]) => [soDigitos(n), v]))
    // Resumo em texto de cada processo, refeito a cada gravação com o que já está guardado.
    // O mesmo processo como autor e como réu: o lado do desfecho não é afirmado.
    const daLista = new Map()
    for (const p of r.fontes.judicial.dados.processos) {
      const d = soDigitos(p.numeroCnj), antes = daLista.get(d)
      daLista.set(d, antes && antes.polo !== p.polo && [antes.polo, p.polo].every(x => ['Autor', 'Réu'].includes(x)) ? { ...p, polo: 'Autor e réu' } : antes ?? p)
    }
    const andamentos = r.andamentos && { ...r.andamentos, processos: Object.fromEntries(Object.entries(r.andamentos.processos ?? {}).map(([n, v]) => {
      const d = soDigitos(n)
      const comIdentidade = porDigitos.has(d) ? { ...v, identidade: porDigitos.get(d) } : v
      return [n, daLista.has(d) ? { ...comIdentidade, resumo: resumirProcessoEmTexto(daLista.get(d), v, titular.nomes) } : comIdentidade]
    })) }
    const { resumo, alertas } = consolidar(r.fontes, titular.nome, identidades)
    // Panorama: os processos em uma frase, para quem lê só o topo do relatório.
    if (andamentos && resumo.judicial) resumo.judicial.panorama = panoramaDosProcessos(r.fontes.judicial.dados.processos, andamentos.processos, identidades)
    return { ...r, ...(andamentos ? { andamentos } : {}), resumo, alertas }
  }

  // Consultar andamentos é nova consulta sobre o titular: só com autorização
  // válida e que cubra "judicial".
  const autorizacaoPermiteJudicial = autorizacaoId => {
    const l = db.prepare('select * from autorizacoes where id = ?').get(autorizacaoId)
    if (!l) return false
    const a = lerAutorizacao(l)
    return a.situacao === 'valida' && a.escopos.includes('judicial')
  }
  function exigirAutorizacaoJudicial(autorizacaoId) {
    if (!autorizacaoPermiteJudicial(autorizacaoId)) throw new ErroServico(403, 'autorizacao_nao_permite', 'A autorização venceu, foi revogada ou não cobre "judicial": nova consulta não permitida.')
  }

  function resumoAndamentos(feitos, numeros) {
    const valores = Object.values(feitos)
    const conta = s => valores.filter(v => v.situacao === s).length
    return { ativos: conta('ativo'), encerrados: conta('encerrado'), indefinidos: conta('indefinida') + conta('nao_encontrado'), falhas: numeros.filter(n => feitos[n]?.situacao === 'falha' && feitos[n].erro !== 'nao_consultado').length, naoConsultados: numeros.filter(n => !feitos[n] || feitos[n].erro === 'nao_consultado').length }
  }
  // Conferência pelo DJEN ligada: processo sem as partes lidas (ou com erro) ainda tem o que buscar.
  const usarDjen = Boolean(djen) && (config.publicacoes.ativo || config.identidadeDjen)
  const faltaDjen = v => usarDjen && (!v || Boolean(v.erroPublicacoes) || !Array.isArray(v.partes))
  function situacaoAndamentos(feitos, numeros) {
    const resumo = resumoAndamentos(feitos, numeros)
    return resumo.naoConsultados || resumo.falhas || numeros.some(n => faltaDjen(feitos[n])) ? 'parcial' : 'concluido'
  }

  // Uma tarefa por análise: a trava e o "pendente" valem só para a própria análise.
  const andamentosEmCurso = new Map()

  // Repetição automática: uma espera por análise; só refaz o que FALHOU (o que ficou fora do teto por rodada
  // não é buscado sozinho), nunca dispara com outra tarefa da mesma análise em curso e é cancelada pelo pedido manual.
  const repeticoesDeAndamentos = new Map(), esperas = new Map()
  const cancelarEspera = id => { clearTimeout(esperas.get(id)); esperas.delete(id) }
  function encerrar() { for (const id of [...esperas.keys()]) cancelarEspera(id); repeticoesDeAndamentos.clear() }
  function iniciarAndamentos(id, { soFalhas = false } = {}) {
    if (!datajud || !config.andamentosMaxPorAnalise) return null
    const linha = db.prepare('select resultado, autorizacao_id from analises where id = ?').get(id)
    if (!linha || !autorizacaoPermiteJudicial(linha.autorizacao_id)) return null
    const r = linha?.resultado ? decifrarJson(chaveCifra, linha.resultado, `analise:${id}`) : null
    const processos = r?.fontes?.judicial?.situacao === 'ok' ? r.fontes.judicial.dados.processos : []
    const numeros = [...new Map(processos.map(p => analisarNumeroCnj(p.numeroCnj)).filter(c => !c.erro).map(c => [c.digitos, c])).values()]
    if (!numeros.length) return null
    // Numa repetição, o que já foi obtido fica; busca-se só o que falta ou falhou,
    // em cada fonte separadamente (DataJud: andamentos; DJEN: partes, publicações
    // e conferência de identidade), até o máximo por rodada.
    const anteriores = r.andamentos?.processos ?? {}
    const faltaDatajud = c => !anteriores[c.formatado] || anteriores[c.formatado].situacao === 'falha'
    // Quem nunca foi consultado vem antes de quem já falhou: falha persistente não segura a fila.
    const alvo = numeros.filter(c => (!soFalhas || anteriores[c.formatado]) && (faltaDatajud(c) || faltaDjen(anteriores[c.formatado]))).sort((a, b) => Number(Boolean(anteriores[a.formatado])) - Number(Boolean(anteriores[b.formatado]))).slice(0, config.andamentosMaxPorAnalise)
    if (!alvo.length) return null
    const formatados = numeros.map(c => c.formatado)
    const fechar = (feitos, situacao) => ({
      situacao: situacao ?? situacaoAndamentos(feitos, formatados),
      iniciadoEm: new Date(config.agora()).toISOString(), total: numeros.length,
      ...(situacao === 'pendente' ? {} : { concluidoEm: new Date(config.agora()).toISOString() }),
      resumo: resumoAndamentos(feitos, formatados),
      processos: feitos,
    })
    const feitos = { ...anteriores }
    gravarAndamentos(id, fechar(feitos, 'pendente'))
    const titular = usarDjen ? titularDaAnalise(id, r) : null
    const existe = () => Boolean(db.prepare('select 1 from analises where id = ?').get(id))
    let seguidosDjen = 0, seguidosDatajud = 0
    const tarefa = emSegundoPlano(async () => {
      // Partes e texto das últimas intimações (DJEN, pelo número): rápido, vem antes do DataJud.
      // Falha aqui não impede os andamentos; o limite do DJEN (429) encerra só esta parte,
      // e o que faltar é buscado na próxima repetição.
      for (const cnj of usarDjen ? alvo.filter(c => faltaDjen(anteriores[c.formatado])) : []) {
        if (!existe()) return
        if (!autorizacaoPermiteJudicial(linha.autorizacao_id)) break
        const inicio = Date.now()
        const { erroPublicacoes: _antes, ...base } = feitos[cnj.formatado] ?? { situacao: 'falha', erro: 'nao_consultado' }
        let erro = null
        try {
          const p = await djen.publicacoesDoProcesso(cnj.digitos, { signal: AbortSignal.timeout(30000), maximo: config.publicacoes.maxPorProcesso, maxCaracteres: config.publicacoes.maxCaracteres, cpf: titular.cpf, nomes: titular.nomes })
          if (!autorizacaoPermiteJudicial(linha.autorizacao_id)) break
          // Para a conferência de identidade bastam partes, advogados e o resultado da leitura do texto;
          // o texto em si só fica com PUBLICACOES_DJEN ligado.
          feitos[cnj.formatado] = { ...base, partes: p.partes ?? [], advogados: p.advogados ?? [], cpfNoTexto: p.cpfNoTexto ?? null, outroCpfJuntoAoNome: Boolean(p.outroCpfJuntoAoNome), totalPublicacoes: p.total, ...(p.desfecho && config.publicacoes.ativo ? { desfechoLido: p.desfecho } : {}),
            ...(p.totalParcial ? { publicacoesParciais: true } : {}), ...(config.publicacoes.ativo ? { publicacoes: p.publicacoes.map(({ chave, ...x }) => x) } : {}) }
        } catch (e) {
          erro = e instanceof ErroFonte ? e.codigo : 'erro_fornecedor'
          feitos[cnj.formatado] = { ...base, erroPublicacoes: erro }
        }
        db.prepare('insert into chamadas_fornecedor (em, fonte, fornecedor, situacao, codigo_erro, duracao_ms, custo_centavos) values (?, ?, ?, ?, ?, ?, ?)')
          .run(config.agora(), 'publicacoes', 'djen', erro ? 'falha' : 'ok', erro, Date.now() - inicio, 0)
        // Fonte no limite ou fora do ar (três erros seguidos): não insistir nesta rodada.
        seguidosDjen = erro ? seguidosDjen + 1 : 0
        if (erro === 'limite_fornecedor' || seguidosDjen >= 3) break
      }
      let semAutorizacao = false
      for (const cnj of alvo.filter(faltaDatajud)) {
        // Eliminada ou autorização revogada/vencida no meio do caminho: parar de consultar.
        if (!existe()) return
        if (!autorizacaoPermiteJudicial(linha.autorizacao_id)) { semAutorizacao = true; break }
        const { resultado, erro } = await chamarDatajud(cnj, 'andamentos')
        // A consulta leva até minutos: se a autorização caiu nesse intervalo, o resultado é descartado.
        if (!autorizacaoPermiteJudicial(linha.autorizacao_id)) { semAutorizacao = true; break }
        const { situacao: _s, erro: _e, ...doDjen } = feitos[cnj.formatado] ?? {}
        feitos[cnj.formatado] = { ...doDjen, ...(erro ? { situacao: 'falha', erro } : resumirProcesso(resultado)) }
        seguidosDatajud = erro ? seguidosDatajud + 1 : 0
        if (erro === 'limite_fornecedor' || seguidosDatajud >= 3) break
      }
      // O que estava na rodada e não chegou a ser tentado (parada por erros seguidos ou limite da fonte) fica marcado,
      // para a repetição pegar. Parada por autorização encerrada não marca nada: não haverá repetição.
      if (!semAutorizacao) for (const cnj of alvo) if (!feitos[cnj.formatado]) feitos[cnj.formatado] = { situacao: 'falha', erro: 'nao_consultado' }
      const final = fechar(feitos)
      gravarAndamentos(id, final)
      // Ficou faltando algo (falha ou limite da fonte): nova tentativa sozinha, poucas vezes e com espera.
      const feitas = repeticoesDeAndamentos.get(id) ?? 0
      const houveFalha = Object.values(final.processos ?? {}).some(v => v.situacao === 'falha' || v.erroPublicacoes)
      if (houveFalha && feitas < config.andamentosRepeticoes) {
        repeticoesDeAndamentos.set(id, feitas + 1)
        cancelarEspera(id)
        const espera = setTimeout(() => {
          esperas.delete(id)
          let tarefa = null
          try { if (!andamentosEmCurso.has(id)) tarefa = iniciarAndamentos(id, { soFalhas: true }) } catch { /* banco fechado ou análise eliminada */ }
          if (!tarefa && !andamentosEmCurso.has(id)) repeticoesDeAndamentos.delete(id)
        }, config.andamentosRepetirAposMs)
        espera.unref(); esperas.set(id, espera)
      } else repeticoesDeAndamentos.delete(id)
    }).catch(() => {
      try { gravarAndamentos(id, fechar(feitos, 'parcial')) } catch { /* banco fechado */ }
    })
    pendentes.add(tarefa)
    andamentosEmCurso.set(id, tarefa)
    tarefa.finally(() => { pendentes.delete(tarefa); if (andamentosEmCurso.get(id) === tarefa) andamentosEmCurso.delete(id) })
    return tarefa
  }

  // Repete a busca de andamentos do que falta ou falhou (ex.: limite do DataJud).
  function atualizarAndamentos(operador, id) {
    exigirDatajud()
    const linha = buscarLinhaAnalise(id)
    if (linha.situacao !== 'concluida') throw new ErroServico(409, 'nao_concluida', 'A análise ainda não foi concluída.')
    exigirAutorizacaoJudicial(linha.autorizacao_id)
    if (andamentosEmCurso.has(linha.id)) throw new ErroServico(409, 'em_andamento', 'A busca de andamentos desta análise ainda está em execução.')
    auditar(operador, 'analise.andamentos_solicitados', linha.id)
    cancelarEspera(linha.id)
    if (!iniciarAndamentos(linha.id)) throw new ErroServico(409, 'sem_processos', 'A análise não tem processos a consultar (nenhum processo, ou todos já consultados).')
    return obterAnalise(operador, linha.id, { auditarLeitura: false })
  }

  function montarAnalise(linha, comResultado) {
    const autorizacao = lerAutorizacao(db.prepare('select * from autorizacoes where id = ?').get(linha.autorizacao_id))
    const base = {
      id: linha.id,
      idOperacao: linha.id_operacao,
      autorizacaoId: linha.autorizacao_id,
      titular: autorizacao.titular,
      fontesSolicitadas: jsonOu(linha.fontes, []),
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
    if (comResultado && linha.resultado) {
      Object.assign(base, decifrarJson(chaveCifra, linha.resultado, `analise:${linha.id}`))
      // "pendente" sem tarefa em memória = o serviço reiniciou no meio da busca: pode ser repetida.
      if (base.andamentos?.situacao === 'pendente' && !andamentosEmCurso.has(linha.id)) base.andamentos = { ...base.andamentos, situacao: 'interrompido' }
    }
    return base
  }

  function buscarLinhaAnalise(id) {
    const linha = db.prepare('select * from analises where id = ?').get(soTexto(id))
    if (!linha) throw naoEncontrado()
    return linha
  }

  function obterAnalise(operador, id, { auditarLeitura = true } = {}) {
    const linha = buscarLinhaAnalise(id)
    if (auditarLeitura) auditar(operador, 'analise.consultada', linha.id)
    return montarAnalise(linha, true)
  }

  // Filtros vão para a auditoria: só passam valores com formato de id, para
  // que um CPF ou nome digitado por engano não fique gravado em claro.
  const filtroId = (v, campo) => {
    if (v === undefined) return
    if (typeof v !== 'string' || !/^[0-9a-f-]{36}$/i.test(v)) throw invalido(`${campo} deve ser um id (UUID).`)
  }

  function listarAnalises(operador, { autorizacaoId, revisao, limite = 50 } = {}) {
    filtroId(autorizacaoId, 'autorizacaoId')
    if (revisao !== undefined && !['pendente', 'conferida', 'contestada'].includes(revisao)) throw invalido('revisao deve ser pendente, conferida ou contestada.')
    const n = Math.min(Math.max(Number(limite) || 50, 1), 200)
    const filtros = [], valores = []
    if (autorizacaoId) { filtros.push('autorizacao_id = ?'); valores.push(soTexto(autorizacaoId)) }
    if (revisao) { filtros.push('revisao = ?'); valores.push(soTexto(revisao)) }
    const linhas = db.prepare(`select * from analises ${filtros.length ? 'where ' + filtros.join(' and ') : ''} order by criada_em desc limit ?`).all(...valores, n)
    auditar(operador, 'analise.listada', null, { autorizacaoId: autorizacaoId ?? null, revisao: revisao ?? null, quantidade: linhas.length })
    return linhas.map(l => montarAnalise(l, false))
  }

  function obterDocumento(operador, analiseId, documentoId) {
    const linha = db.prepare('select * from documentos where id = ? and analise_id = ?').get(soTexto(documentoId), soTexto(analiseId))
    if (!linha) throw naoEncontrado()
    auditar(operador, 'documento.baixado', linha.id, { analiseId: linha.analise_id, fonte: linha.fonte })
    return { tipo: linha.tipo, nome: linha.nome, sha256: linha.sha256, conteudo: decifrar(chaveCifra, linha.conteudo, `documento:${linha.id}`) }
  }

  // Executou ou repetiu a execução: não revisa nem decide identidade.
  const ehExecutor = (linha, operador) => [linha.executada_por, linha.reexecutada_por].some(e => e && e.toLowerCase() === operador.toLowerCase())

  function revisarAnalise(operador, id, { decisao, nota } = {}) {
    if (!['conferida', 'contestada'].includes(decisao)) throw invalido('decisao deve ser conferida ou contestada.')
    const textoNota = textoObrigatorio(nota, 'nota', 4000)
    const linha = buscarLinhaAnalise(id)
    if (linha.situacao !== 'concluida') throw new ErroServico(409, 'nao_concluida', 'A análise ainda não foi concluída.')
    if (ehExecutor(linha, operador)) throw new ErroServico(403, 'revisor_igual_executor', 'Quem executou a análise não pode revisá-la.')
    transacao(db, () => {
      db.prepare('update analises set revisao = ?, revisada_por = ?, revisada_em = ?, revisao_nota = ? where id = ?')
        .run(decisao, operador, config.agora(), cifrarJson(chaveCifra, textoNota, `revisao:${linha.id}`), linha.id)
      auditar(operador, 'analise.revisada', linha.id, { decisao, anterior: linha.revisao })
    })
    return obterAnalise(operador, linha.id, { auditarLeitura: false })
  }

  // Tira um processo (pelos dígitos) de um resultado de análise. null se não está
  // ali ou se, ali, não foi achado só pelo nome.
  function semProcesso(r, digitos) {
    const processos = r.fontes?.judicial?.situacao === 'ok' ? r.fontes.judicial.dados.processos : []
    const doProcesso = processos.filter(p => soDigitos(p.numeroCnj) === digitos)
    if (!doProcesso.length || doProcesso.some(p => p.identificadoPor !== 'nome')) return null
    const restantes = processos.filter(p => soDigitos(p.numeroCnj) !== digitos)
    const semChave = o => Object.fromEntries(Object.entries(o ?? {}).filter(([n]) => soDigitos(n) !== digitos))
    const enriquecidos = semChave(r.andamentos?.processos)
    const numeros = [...new Set(restantes.map(p => analisarNumeroCnj(p.numeroCnj)).filter(c => !c.erro).map(c => c.formatado))]
    return {
      ...r,
      fontes: { ...r.fontes, judicial: { ...r.fontes.judicial, dados: { ...r.fontes.judicial.dados, processos: restantes } } },
      identidades: semChave(r.identidades),
      // O histórico de decisões anteriores sobre este processo perde o número.
      ...(r.decisoesIdentidade ? { decisoesIdentidade: r.decisoesIdentidade.map(d => ({ ...d, itens: d.itens.map(i => { if (soDigitos(i.numero) !== digitos) return i; const { numero, ...resto } = i; return resto }) })) } : {}),
      homonimosDescartados: (r.homonimosDescartados ?? 0) + 1,
      ...(r.andamentos ? { andamentos: { ...r.andamentos, total: numeros.length, resumo: resumoAndamentos(enriquecidos, numeros), processos: enriquecidos,
        situacao: ['concluido', 'parcial'].includes(r.andamentos.situacao) ? situacaoAndamentos(enriquecidos, numeros) : r.andamentos.situacao } } : {}),
    }
  }

  // Coluna em JSON com defeito não derruba a listagem inteira.
  const jsonOu = (texto, padrao) => { try { return JSON.parse(texto) } catch { return padrao } }

  // O que foi conferido mudou: a revisão volta a pendente, guardando a anterior.
  function reabrirRevisao(linhaAnalise, r, operador) {
    if (linhaAnalise.revisao === 'pendente') return r
    db.prepare("update analises set revisao = 'pendente', revisada_por = null, revisada_em = null, revisao_nota = null where id = ?").run(linhaAnalise.id)
    auditar(operador, 'analise.revisao_reaberta', linhaAnalise.id, { anterior: linhaAnalise.revisao, motivo: 'identidade_decidida' })
    return { ...r, revisaoAnterior: { situacao: linhaAnalise.revisao, por: linhaAnalise.revisada_por, em: new Date(linhaAnalise.revisada_em).toISOString(),
      nota: linhaAnalise.revisao_nota ? decifrarJson(chaveCifra, linhaAnalise.revisao_nota, `revisao:${linhaAnalise.id}`) : null } }
  }

  // Decisão de identidade por processo, de quem revisa, sempre com nota:
  //   titular   confirma: deixa de pedir conferência e pode ser monitorado;
  //   pendente  desfaz uma confirmação (ou um descarte lembrado);
  //   homonimo  APAGA o processo na hora, porque é dado de outra pessoa: desta
  //             análise, das outras análises e do monitoramento do mesmo titular.
  //             Fica só o HMAC do número, para a próxima análise não trazê-lo de volta.
  // Só se descarta o que não tem confirmação (CPF na origem ou no texto,
  // declaração do titular, conferência anterior). Como muda o resultado, não
  // pode ser quem executou a análise, e uma análise já revisada volta a pendente.
  function decidirIdentidade(operador, id, { decisoes, nota } = {}) {
    if (!Array.isArray(decisoes) || !decisoes.length || decisoes.length > 100) throw invalido('decisoes deve ser uma lista de 1 a 100 itens { numero, decisao }.')
    const textoNota = textoObrigatorio(nota, 'nota', 2000)
    const linha = buscarLinhaAnalise(id)
    if (linha.situacao !== 'concluida' || !linha.resultado) throw new ErroServico(409, 'nao_concluida', 'A análise ainda não foi concluída.')
    if (ehExecutor(linha, operador)) throw new ErroServico(403, 'revisor_igual_executor', 'Quem executou a análise não pode decidir a identidade dos processos.')
    if (andamentosEmCurso.has(linha.id)) throw new ErroServico(409, 'em_andamento', 'A busca de andamentos desta análise ainda está em execução: aguarde para decidir.')
    const pedidos = new Map()
    for (const d of decisoes) {
      const digitos = soDigitos(typeof d?.numero === 'string' ? d.numero : '')
      if (typeof d?.numero !== 'string' || digitos.length < 15 || digitos.length > 25) throw invalido('numero deve ser o número do processo como aparece na análise.', 'numero_invalido')
      if (!['titular', 'homonimo', 'pendente'].includes(d.decisao)) throw invalido('decisao deve ser titular, homonimo ou pendente.')
      if (pedidos.has(digitos)) throw invalido('O mesmo processo aparece mais de uma vez no pedido.', 'numero_repetido')
      if (d.semConferencia !== undefined && (d.semConferencia !== true || d.decisao !== 'homonimo')) throw invalido('semConferencia só aceita true, em decisão "homonimo".')
      pedidos.set(digitos, { decisao: d.decisao, semConferencia: d.semConferencia === true })
    }
    let descartes = 0
    const outrasAfetadas = new Set(), rebaixar = new Set()
    transacao(db, () => {
      let atual = decifrarJson(chaveCifra, db.prepare('select resultado from analises where id = ?').get(linha.id).resultado, `analise:${linha.id}`)
      if (atual.fontes?.judicial?.situacao !== 'ok') throw new ErroServico(409, 'sem_processos', 'A análise não tem processos.')
      const titular = titularDaAnalise(linha.id, atual)
      const antes = avaliarIdentidades(atual.fontes.judicial.dados.processos, atual.andamentos?.processos, atual.identidades, titular.nomes, titular.declarados)
      const em = new Date(config.agora()).toISOString()
      const itens = []
      for (const [digitos, { decisao, semConferencia }] of pedidos) {
        const nh = hmacNumero(digitos)
        const doProcesso = atual.fontes.judicial.dados.processos.filter(p => soDigitos(p.numeroCnj) === digitos)
        if (!doProcesso.length) {
          // Desfazer um descarte: o processo já não está na análise; some só a lembrança, e a próxima análise o traz de volta.
          if (decisao === 'pendente' && db.prepare('delete from homonimos_descartados where cpf_hmac = ? and numero_hmac = ?').run(linha.cpf_hmac, nh).changes) {
            auditar(operador, 'analise.identidade_decidida', linha.id, { decisao: 'descarte_desfeito', processo: nh })
            itens.push({ decisao: 'descarte_desfeito' })
            if (atual.homonimosDescartados) atual = { ...atual, homonimosDescartados: Math.max(0, atual.homonimosDescartados - 1) }
            continue
          }
          throw invalido('Um dos processos informados não está nesta análise.', 'processo_nao_encontrado')
        }
        const numero = doProcesso[0].numeroCnj
        const ident = antes[numero]
        const semDecisao = Object.fromEntries(Object.entries(atual.identidades ?? {}).filter(([n]) => soDigitos(n) !== digitos))
        let outrasAnalises = 0, conferenciaDispensada = false, soDaMarca = false
        // Marca no acompanhamento: 1 = veio de CPF/declaração numa análise (que pode já ter expirado); 2 = só de conferência manual.
        const marca = Number(db.prepare('select max(confirmado) c from monitorados where cpf_hmac = ? and numero_hmac = ?').get(linha.cpf_hmac, nh)?.c ?? 0)
        if (decisao === 'titular') atual = { ...atual, identidades: { ...semDecisao, [numero]: { decisao: 'titular', por: operador, em } } }
        else if (decisao === 'pendente') {
          if (!ident.sinais.includes('conferido_na_revisao')) {
            // A confirmação pode ter ficado só no acompanhamento (a análise que a registrou expirou): desfazer tira a marca.
            // Só a marca que veio de conferência manual: a que veio do CPF ou de declaração do titular não se desfaz.
            if (marca !== 2 || ident.conclusao === 'confirmado') throw new ErroServico(409, 'sem_decisao', `O processo ${numero} não tem confirmação manual a desfazer.`)
            soDaMarca = true
          } else atual = { ...atual, identidades: semDecisao }
          rebaixar.add(digitos)
        } else {
          if (ident.sinais.includes('identificado_por_cpf')) throw new ErroServico(409, 'identificado_por_cpf', `O processo ${numero} foi identificado pelo CPF do titular: não pode ser descartado como homônimo.`)
          if (ident.sinais.includes('declarado_pelo_titular')) throw new ErroServico(409, 'declarado_pelo_titular', `O processo ${numero} foi declarado pelo próprio titular: não pode ser descartado como homônimo.`)
          if (ident.conclusao === 'confirmado') {
            throw new ErroServico(409, 'identidade_confirmada', ident.sinais.includes('cpf_no_texto')
              ? `O CPF do titular aparece no texto do processo ${numero}: não pode ser descartado como homônimo.`
              : `O processo ${numero} foi confirmado na revisão: desfaça a confirmação (decisao "pendente") antes de descartar.`)
          }
          // Confirmado no acompanhamento por uma análise que já expirou: o descarte apagaria o acompanhado.
          if (marca) throw new ErroServico(409, 'identidade_confirmada', marca === 2
            ? `O processo ${numero} está confirmado no acompanhamento por conferência manual: desfaça a confirmação (decisao "pendente") antes de descartar.`
            : `O processo ${numero} foi confirmado como do titular (CPF ou declaração) em análise anterior e está em acompanhamento: não pode ser descartado como homônimo.`)
          // A conferência pelo DJEN ainda não leu este processo: o CPF do titular pode estar no texto.
          // Quando ela não pode mais ser feita (autorização encerrada, diário fora), quem decide assume isso por escrito: semConferencia.
          const faltaConferir = faltaDjen(Object.entries(atual.andamentos?.processos ?? {}).find(([n]) => soDigitos(n) === digitos)?.[1]) && analisarNumeroCnj(numero).erro === undefined
          if (faltaConferir && !semConferencia) {
            throw new ErroServico(409, 'conferencia_incompleta', `A conferência de identidade do processo ${numero} ainda não foi feita: repita a busca de andamentos antes de descartar; se ela não puder ser feita, envie semConferencia: true nesta decisão.`)
          }
          conferenciaDispensada = faltaConferir
          // Outra análise do titular ainda em execução, ou conferindo andamentos, pode confirmar este processo pelo CPF: esperar.
          if (db.prepare("select 1 from analises where cpf_hmac = ? and id <> ? and situacao = 'executando'").get(linha.cpf_hmac, linha.id) ||
              db.prepare('select id from analises where cpf_hmac = ? and id <> ?').all(linha.cpf_hmac, linha.id).some(o => andamentosEmCurso.has(o.id))) {
            throw new ErroServico(409, 'analise_em_execucao', 'Há outra análise deste titular em execução: aguarde o fim dela para descartar um processo.')
          }
          // O descarte vale para o titular inteiro: se em QUALQUER outra análise dele o processo está
          // confirmado (CPF na origem ou no texto, declarado, conferido), nada é descartado.
          const outras = db.prepare("select * from analises where cpf_hmac = ? and id <> ? and situacao = 'concluida' and resultado is not null").all(linha.cpf_hmac, linha.id)
            .map(o => ({ o, r: decifrarJson(chaveCifra, o.resultado, `analise:${o.id}`) }))
            .filter(x => x.r.fontes?.judicial?.situacao === 'ok' && x.r.fontes.judicial.dados.processos.some(p => soDigitos(p.numeroCnj) === digitos))
          for (const { o, r } of outras) {
            const t = titularDaAnalise(o.id, r)
            const la = avaliarIdentidades(r.fontes.judicial.dados.processos, r.andamentos?.processos, r.identidades, t.nomes, t.declarados)
            const naOutra = Object.entries(la).find(([n]) => soDigitos(n) === digitos)?.[1]
            if (naOutra?.conclusao === 'confirmado') throw new ErroServico(409, 'identidade_confirmada', `O processo ${numero} está confirmado como do titular em outra análise (${naOutra.sinais.join(', ')}): não pode ser descartado como homônimo.`)
          }
          atual = semProcesso(atual, digitos)
          descartes++
          db.prepare('insert or replace into homonimos_descartados (cpf_hmac, numero_hmac, em, por) values (?, ?, ?, ?)').run(linha.cpf_hmac, nh, config.agora(), operador)
          // Nas outras análises o processo também sai, com o mesmo rastro: decisão registrada, revisão reaberta, auditoria.
          for (const { o, r } of outras) {
            let sem = semProcesso(r, digitos)
            if (!sem) continue
            // Uma entrada por chamada em cada análise afetada, com um item por processo (um lote não empurra o histórico para fora).
            const historico = sem.decisoesIdentidade ?? []
            const item = { decisao: 'homonimo', decididoEmOutraAnalise: true }
            sem = { ...sem, decisoesIdentidade: outrasAfetadas.has(o.id) && historico.length
              ? [...historico.slice(0, -1), { ...historico.at(-1), itens: [...historico.at(-1).itens, item] }]
              : [...historico, { em, por: operador, nota: textoNota, itens: [item] }].slice(-50) }
            outrasAfetadas.add(o.id)
            sem = reabrirRevisao(db.prepare('select * from analises where id = ?').get(o.id), sem, operador)
            db.prepare('update analises set resultado = ? where id = ?').run(cifrarJson(chaveCifra, comIdentidades(o.id, sem), `analise:${o.id}`), o.id)
            auditar(operador, 'analise.identidade_decidida', o.id, { decisao, processo: nh, decididoNaAnalise: linha.id })
            outrasAnalises++
          }
          // E sai do monitoramento, com as novidades guardadas, em qualquer autorização do titular.
          for (const mon of db.prepare('select id from monitorados where cpf_hmac = ? and numero_hmac = ?').all(linha.cpf_hmac, nh)) {
            db.prepare('delete from monitoramento_eventos where monitorado_id = ?').run(mon.id)
            db.prepare('delete from monitorados where id = ?').run(mon.id)
            auditar(operador, 'monitoramento.encerrado', mon.id, { motivo: 'homonimo' })
          }
        }
        auditar(operador, 'analise.identidade_decidida', linha.id, { decisao, processo: nh, conclusaoAnterior: ident.conclusao, sinais: ident.sinais, ...(soDaMarca ? { marcaDoAcompanhamento: true } : {}), ...(outrasAnalises ? { outrasAnalises } : {}), ...(conferenciaDispensada ? { semConferencia: true } : {}) })
        // Do homônimo não fica o número; das demais decisões, sim.
        itens.push({ decisao, conclusaoAnterior: ident.conclusao, ...(soDaMarca ? { marcaDoAcompanhamento: true } : {}), ...(conferenciaDispensada ? { semConferencia: true } : {}), ...(decisao === 'homonimo' ? {} : { numero }) })
      }
      atual = { ...atual, decisoesIdentidade: [...(atual.decisoesIdentidade ?? []), { em, por: operador, nota: textoNota, itens }].slice(-50) }
      atual = reabrirRevisao(linha, atual, operador)
      db.prepare('update analises set resultado = ? where id = ?').run(cifrarJson(chaveCifra, comIdentidades(linha.id, atual), `analise:${linha.id}`), linha.id)
    })
    // Como na eliminação: a versão anterior (com o processo do homônimo) não fica no arquivo de log do banco.
    if (descartes) db.exec('pragma wal_checkpoint(truncate)')
    // Relatório salvo em claro antes do descarte ainda traz o processo do homônimo: sai do disco (pode ser gerado de novo).
    if (descartes) for (const id of [linha.id, ...outrasAfetadas]) apagarRelatorio(id)
    for (const d of rebaixar) db.prepare('update monitorados set confirmado = 0 where cpf_hmac = ? and numero_hmac = ?').run(linha.cpf_hmac, hmacNumero(d))
    sincronizarConfirmados(linha.cpf_hmac)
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
    // Processo ainda não confirmado pode ser de um homônimo: na resposta ao titular
    // não vão as partes, os advogados nem o texto das decisões desses processos.
    // Havendo processo não confirmado na análise, as notas livres de quem revisou também não vão (podem citar a outra parte).
    const semNotas = a => {
      const tirar = x => { if (!x || typeof x !== 'object' || x.nota == null) return x; const { nota, ...resto } = x; return { ...resto, notaOmitida: true } }
      return { ...a, ...(a.revisao ? { revisao: tirar(a.revisao) } : {}), ...(a.revisaoAnterior ? { revisaoAnterior: tirar(a.revisaoAnterior) } : {}), ...(Array.isArray(a.decisoesIdentidade) ? { decisoesIdentidade: a.decisoesIdentidade.map(tirar) } : {}) }
    }
    // O panorama soma desfechos e posições de processos que podem ser de outra pessoa: também não vai.
    const semPanorama = a => { if (!a.resumo?.judicial?.panorama) return a; const { panorama, ...judicial } = a.resumo.judicial; return { ...a, resumo: { ...a.resumo, judicial } } }
    // A decisão olha TODOS os processos da análise (não só os que já têm andamentos): com um só não confirmado, notas e panorama não vão.
    const temNaoConfirmado = l => {
      try {
        const r = decifrarJson(chaveCifra, l.resultado, `analise:${l.id}`)
        if (r.fontes?.judicial?.situacao !== 'ok') return false
        const t = titularDaAnalise(l.id, r)
        return Object.values(avaliarIdentidades(r.fontes.judicial.dados.processos, r.andamentos?.processos, r.identidades, t.nomes, t.declarados)).some(v => v.conclusao !== 'confirmado')
      } catch { return true }
    }
    const semTerceiros = (a0, restrito) => { const a = restrito ? semPanorama(semNotas(a0)) : a0; return (!a.andamentos?.processos ? a : { ...a, andamentos: { ...a.andamentos, processos: Object.fromEntries(Object.entries(a.andamentos.processos).map(([n, v]) => {
      if (v.identidade?.conclusao === 'confirmado') return [n, v]
      const { partes, advogados, publicacoes, resumo, desfechoLido, ...resto } = v
      const { advogadoEmComum, ...identidade } = resto.identidade ?? {}
      return [n, { ...resto, ...(resto.identidade ? { identidade } : {}), terceirosOmitidos: true }]
    })) } }) }
    const analises = db.prepare('select * from analises where cpf_hmac = ? order by criada_em').all(cpfHmac).map(l => semTerceiros(montarAnalise(l, true), Boolean(l.resultado) && temNaoConfirmado(l)))
    // O mesmo vale para o acompanhamento: texto de publicação só de processo confirmado em alguma análise do titular.
    const confirmados = confirmadosDoTitular(cpfHmac)
    const monitorados = db.prepare('select * from monitorados where cpf_hmac = ? order by criado_em').all(cpfHmac).map(l => ({ m: montarMonitorado(l, { comEstado: true }), marcado: Boolean(l.confirmado) })).map(({ m, marcado }) => (marcado || confirmados.has(soDigitos(m.numeroCnj)) ? m : {
      ...m, terceirosOmitidos: true,
      novidades: (m.novidades ?? []).map(n => ({ ...n, movimentos: n.movimentos.map(x => { if (x.tipo !== 'publicacao') return x; const { texto, ...resto } = x; return resto }) })),
    }))
    auditar(operador, 'titular.acesso', cpfHmac, { autorizacoes: autorizacoes.length, analises: analises.length, monitorados: monitorados.length })
    return { autorizacoes, analises, monitorados }
  }

  function eliminarTitular(operador, entrada) {
    const cpfHmac = cpfObrigatorio(entrada)
    const r = transacao(db, () => {
      const analises = Number(db.prepare('delete from analises where cpf_hmac = ?').run(cpfHmac).changes)
      const monitorados = Number(db.prepare('delete from monitorados where cpf_hmac = ?').run(cpfHmac).changes)
      const autorizacoes = Number(db.prepare('delete from autorizacoes where cpf_hmac = ?').run(cpfHmac).changes)
      db.prepare('delete from homonimos_descartados where cpf_hmac = ?').run(cpfHmac)
      auditar(operador, 'titular.eliminado', cpfHmac, { autorizacoes, analises, monitorados })
      return { autorizacoes, analises, monitorados }
    })
    db.exec('pragma wal_checkpoint(truncate)')
    limparRelatorios()
    return { eliminado: true, ...r }
  }

  // ---------- manutenção ----------

  // Relatórios salvos em claro por `npm run analisar`: quando a análise deixa de
  // existir (expurgo, eliminação, revogação com eliminação), o arquivo vai junto.
  function apagarRelatorio(id) {
    if (!config.pastaRelatorios || !/^[0-9a-f-]{36}$/.test(id)) return
    try { fs.unlinkSync(path.join(config.pastaRelatorios, `analise-${id}.html`)) } catch { /* não havia */ }
  }

  function limparRelatorios() {
    if (!config.pastaRelatorios) return 0
    let apagados = 0
    try {
      for (const nome of fs.readdirSync(config.pastaRelatorios)) {
        const m = /^analise-([0-9a-f-]{36})\.html$/i.exec(nome)
        if (!m || db.prepare('select 1 from analises where id = ?').get(m[1].toLowerCase())) continue
        try { fs.unlinkSync(path.join(config.pastaRelatorios, nome)); apagados++ } catch { /* já removido */ }
      }
    } catch { /* pasta ainda não existe */ }
    return apagados
  }

  function expurgar(operador = 'sistema') {
    const agora = config.agora()
    const limiteAutorizacao = new Intl.DateTimeFormat('sv-SE', { timeZone: fuso }).format(agora - config.retencaoAutorizacaoDias * DIA)
    const r = transacao(db, () => {
      const analises = Number(db.prepare('delete from analises where expira_em < ?').run(agora).changes)
      // Acompanhamento encerrado e novidades antigas seguem a retenção das análises.
      const limiteAnalise = agora - config.retencaoAnaliseDias * DIA
      // Mesmo sem o ciclo de verificação rodando, autorização revogada ou vencida encerra o acompanhamento.
      const encerradosAgora = db.prepare(`update monitorados set situacao = 'encerrado', encerrado_em = ?,
          motivo_encerramento = (select case when a.revogada_em is not null then 'autorizacao_revogada' else 'autorizacao_vencida' end from autorizacoes a where a.id = monitorados.autorizacao_id)
        where situacao = 'ativo' and autorizacao_id in (select id from autorizacoes where revogada_em is not null or valida_ate < ?)`).run(agora, hoje()).changes
      if (encerradosAgora) auditar(operador, 'monitoramento.encerrado', null, { motivo: 'autorizacao_revogada_ou_vencida', quantidade: Number(encerradosAgora) })
      const monitorados = Number(db.prepare("delete from monitorados where situacao = 'encerrado' and encerrado_em < ?").run(limiteAnalise).changes)
      const novidades = Number(db.prepare('delete from monitoramento_eventos where em < ?').run(limiteAnalise).changes)
      const autorizacoes = Number(db.prepare('delete from autorizacoes where valida_ate < ? or (revogada_em is not null and revogada_em < ?)')
        .run(limiteAutorizacao, agora - config.retencaoAutorizacaoDias * DIA).changes)
      // A lembrança dos descartes só serve enquanto há autorização do titular.
      db.prepare('delete from homonimos_descartados where cpf_hmac not in (select cpf_hmac from autorizacoes)').run()
      const corte = agora - config.retencaoAuditoriaDias * DIA
      const auditoria = Number(db.prepare('delete from auditoria where em < ?').run(corte).changes)
      db.prepare('delete from chamadas_fornecedor where em < ?').run(corte)
      if (analises || autorizacoes || auditoria || monitorados || novidades) auditar(operador, 'expurgo', null, { analises, autorizacoes, auditoria, monitorados, novidades })
      return { analises, autorizacoes, auditoria, monitorados, novidades }
    })
    if (r.analises || r.autorizacoes || r.monitorados || r.novidades) db.exec('pragma wal_checkpoint(truncate)')
    const relatorios = limparRelatorios()
    return { ...r, ...(relatorios ? { relatorios } : {}) }
  }

  // Uma execução derrubada no meio (queda do processo) fica "interrompida" e
  // pode ser repetida com o mesmo idOperacao, que é repassado ao fornecedor.
  // Na partida: análises recentes cujos andamentos ficaram com falha voltam para a repetição automática
  // (as esperas em memória se perdem quando o serviço reinicia).
  function retomarAndamentos() {
    if (!datajud || !config.andamentosRepeticoes) return 0
    let retomadas = 0
    for (const l of db.prepare("select id, resultado, autorizacao_id from analises where situacao = 'concluida' and resultado is not null and concluida_em >= ? order by concluida_em desc limit 50").all(config.agora() - 86_400_000)) {
      try {
        if (esperas.has(l.id) || andamentosEmCurso.has(l.id) || !autorizacaoPermiteJudicial(l.autorizacao_id)) continue
        const r = decifrarJson(chaveCifra, l.resultado, `analise:${l.id}`)
        const comFalha = Object.values(r.andamentos?.processos ?? {}).some(v => v.situacao === 'falha' || v.erroPublicacoes)
        // Busca que estava em curso quando o serviço parou: recomeça inteira (o que já foi obtido fica).
        const interrompida = r.andamentos?.situacao === 'pendente'
        if (!comFalha && !interrompida) continue
        repeticoesDeAndamentos.set(l.id, 1)
        // Escalonadas: as esperas não vencem todas no mesmo instante (o diário aceita 20 requisições por janela).
        const espera = setTimeout(() => {
          esperas.delete(l.id)
          let tarefa = null
          try { if (!andamentosEmCurso.has(l.id)) tarefa = iniciarAndamentos(l.id, { soFalhas: !interrompida }) } catch { /* banco fechado ou análise eliminada */ }
          if (!tarefa && !andamentosEmCurso.has(l.id)) repeticoesDeAndamentos.delete(l.id)
        }, config.andamentosRepetirAposMs + retomadas * Math.min(60_000, config.andamentosRepetirAposMs))
        espera.unref(); esperas.set(l.id, espera)
        retomadas++
      } catch { /* análise ilegível */ }
    }
    return retomadas
  }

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
    return linhas.map(l => ({ id: l.id, em: new Date(l.em).toISOString(), operador: l.operador, acao: l.acao, alvo: l.alvo, detalhe: l.detalhe ? jsonOu(l.detalhe, null) : null }))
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
    auditar(operador, 'processo.consultado', hmacCpf(chaveHmac, `cnj:${cnj.digitos}`), { tribunal: cnj.tribunal, ...(erro ? { erro } : { encontrado: resultado.encontrado }) })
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
    const estadoCompleto = l.estado ? decifrarJson(chaveCifra, l.estado, `monitorado:${l.id}:estado`) : null
    const { chaves, ...estado } = estadoCompleto ?? {}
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
      totalMovimentos: estado?.totalMovimentos ?? null,
      ultimoMovimentoEm: estado?.ultimoMovimentoEm ?? null,
      ultimaNovidadeEm: l.ultima_novidade_em ? new Date(l.ultima_novidade_em).toISOString() : null,
    }
    if (comEstado) {
      m.estado = estadoCompleto ? estado : null
      m.novidades = db.prepare('select * from monitoramento_eventos where monitorado_id = ? order by id desc limit 50').all(l.id)
        .map(e => ({ em: new Date(e.em).toISOString(), novos: e.novos, movimentos: decifrarJson(chaveCifra, e.detalhe, `evento:${e.id}`) }))
    }
    return m
  }

  function buscarMonitorado(id) {
    const l = db.prepare('select * from monitorados where id = ?').get(soTexto(id))
    if (!l) throw naoEncontrado()
    return l
  }

  // Processos de uma análise: entram sozinhos só os de identidade confirmada
  // (achados pelo CPF, com o CPF do titular no texto, ou conferidos na revisão).
  // Os demais achados pelo nome entram se o operador listar o número.
  function numerosDaAnalise(analiseId, autorizacaoId) {
    const linha = buscarLinhaAnalise(analiseId)
    if (linha.autorizacao_id !== autorizacaoId) throw invalido('A análise informada é de outra autorização.', 'analise_de_outra_autorizacao')
    if (linha.situacao !== 'concluida' || !linha.resultado) throw new ErroServico(409, 'nao_concluida', 'A análise ainda não foi concluída.')
    const r = decifrarJson(chaveCifra, linha.resultado, `analise:${linha.id}`)
    const judicial = r.fontes?.judicial
    if (judicial?.situacao !== 'ok') return []
    const titular = titularDaAnalise(linha.id, r)
    const identidades = avaliarIdentidades(judicial.dados.processos, r.andamentos?.processos, r.identidades, titular.nomes, titular.declarados)
    return [...new Set(judicial.dados.processos.filter(p => identidades[p.numeroCnj]?.conclusao === 'confirmado').map(p => p.numeroCnj))]
  }

  function incluirMonitoramento(operador, autorizacaoId, entrada = {}) {
    exigirDatajud()
    const autorizacao = buscarAutorizacao(autorizacaoId)
    if (autorizacao.situacao !== 'valida') throw new ErroServico(403, `autorizacao_${autorizacao.situacao}`, `Autorização ${autorizacao.situacao}: monitoramento não permitido.`)
    if (!autorizacao.escopos.includes('judicial')) throw new ErroServico(403, 'fora_do_escopo', 'O termo não autoriza: judicial.')
    const { numeros = [], analiseId } = entrada
    if (!Array.isArray(numeros) || numeros.length > 100) throw invalido('numeros deve ser uma lista de até 100 números CNJ.')
    if (!numeros.length && !analiseId) throw invalido('Informe numeros, analiseId ou os dois.')
    const candidatos = [...numeros, ...(analiseId ? numerosDaAnalise(soTexto(analiseId), autorizacao.id) : [])]
    const validos = new Map(), recusados = []
    for (const n of candidatos) {
      const cnj = analisarNumeroCnj(n)
      if (cnj.erro) recusados.push({ numero: soTexto(n).slice(0, 40), motivo: cnj.erro })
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
          // Reativado: recomeça como novo (linha de base na próxima verificação).
          db.prepare(`update monitorados set situacao = 'ativo', motivo_encerramento = null, encerrado_em = null, estado = null, verificado_em = null, confirmado = 0,
              ultimo_erro = null, ultima_novidade_em = null, criado_por = ?, criado_em = ?, analise_id = ? where id = ?`)
            .run(operador, config.agora(), analiseId ? soTexto(analiseId) : null, existente.id)
          db.prepare('delete from monitoramento_eventos where monitorado_id = ?').run(existente.id)
          incluidos.push(existente.id)
          continue
        }
        const id = novoId()
        db.prepare(`insert into monitorados (id, autorizacao_id, cpf_hmac, numero_hmac, numero, tribunal, analise_id, situacao, criado_por, criado_em)
                    values (?, ?, ?, ?, ?, ?, ?, 'ativo', ?, ?)`).run(
          id, autorizacao.id, cpfHmac, nh, cifrarJson(chaveCifra, cnj.formatado, `monitorado:${id}:numero`), cnj.tribunal,
          analiseId ? soTexto(analiseId) : null, operador, config.agora())
        incluidos.push(id)
      }
      auditar(operador, 'monitoramento.incluido', autorizacao.id, { incluidos: incluidos.length, jaMonitorados: jaMonitorados.length, recusados: recusados.length, analiseId: analiseId ?? null })
    })
    sincronizarConfirmados(cpfHmac)
    const ler = ids => ids.map(id => montarMonitorado(buscarMonitorado(id)))
    return { incluidos: ler(incluidos), jaMonitorados: ler(jaMonitorados), recusados }
  }

  function listarMonitoramento(operador, { autorizacaoId, situacao, limite = 100 } = {}) {
    filtroId(autorizacaoId, 'autorizacaoId')
    if (situacao !== undefined && !['ativo', 'encerrado'].includes(situacao)) throw invalido('situacao deve ser ativo ou encerrado.')
    const n = Math.min(Math.max(Number(limite) || 100, 1), 500)
    const filtros = [], valores = []
    if (autorizacaoId) { filtros.push('autorizacao_id = ?'); valores.push(soTexto(autorizacaoId)) }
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
    totalMovimentos: r.registros.reduce((a, g) => a + g.totalMovimentos, 0),
    ultimoMovimentoEm: r.registros.flatMap(g => g.movimentos.map(m => m.data)).filter(Boolean).sort().pop() ?? null,
    registros: r.registros.map(g => ({
      grau: g.grau, classe: g.classe?.nome ?? null, orgaoJulgador: g.orgaoJulgador?.nome ?? null,
      dataAjuizamento: g.dataAjuizamento, atualizadoEm: g.atualizadoEm, totalMovimentos: g.totalMovimentos,
      movimentos: g.movimentos.slice(0, 20),
    })),
  })

  let verificando = false
  // Aviso ao sistema de origem (AVISO_URL): só identificadores, nunca CPF, nome, número de processo ou texto.
  // Assinado: cabeçalho X-Credores-Assinatura = HMAC-SHA256(segredo, "<instante>.<corpo>") em hexadecimal.
  // Uma tentativa; a falha fica registrada e não afeta a verificação (o sistema de origem ainda pode consultar a lista).
  async function avisar(evento, dados) {
    if (!config.aviso) return null
    const instante = String(config.agora())
    // id: para quem recebe descartar repetição sem guardar o corpo.
    const corpo = JSON.stringify({ id: crypto.randomUUID(), evento, em: new Date(config.agora()).toISOString(), ...dados })
    const assinatura = crypto.createHmac('sha256', config.aviso.segredo).update(`${instante}.${corpo}`).digest('hex')
    const inicio = Date.now()
    let situacao = 'entregue'
    try {
      const r = await fetch(config.aviso.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000), body: corpo,
        headers: { 'content-type': 'application/json', 'user-agent': 'credores-api/1.0', 'x-credores-instante': instante, 'x-credores-assinatura': assinatura } })
      try { await r.body?.cancel() } catch { /* sem corpo */ }
      if (!r.ok) situacao = `http_${r.status}`
    } catch (e) { situacao = e?.name === 'TimeoutError' ? 'tempo_esgotado' : 'falha_rede' }
    try {
      db.prepare('insert into chamadas_fornecedor (em, fonte, fornecedor, situacao, codigo_erro, duracao_ms, custo_centavos) values (?, ?, ?, ?, ?, ?, ?)')
        .run(config.agora(), 'aviso', 'sistema-de-origem', situacao === 'entregue' ? 'ok' : 'falha', situacao === 'entregue' ? null : situacao, Date.now() - inicio, 0)
    } catch { /* banco fechado no encerramento: a verificação já foi gravada */ }
    return situacao
  }

  // O que a leitura atual devolveu nunca é cortado (cortar faria voltar como novidade); das chaves antigas,
  // as de publicação vêm antes das de andamento e o total guardado para aí em 6.000.
  function chavesParaGuardar(lidas, andamentos, conhecidos) {
    const atuais = new Set([...lidas, ...andamentos])
    const antigas = [...conhecidos].filter(c => !atuais.has(c))
    const pub = c => c.startsWith('p2|') || c.startsWith('pub|')
    return [...atuais, ...[...antigas.filter(pub), ...antigas.filter(c => !pub(c))].slice(0, Math.max(0, 6000 - atuais.size))]
  }

  async function verificarMonitoramento(operador = 'sistema', { limite } = {}) {
    exigirDatajud()
    if (verificando) throw new ErroServico(409, 'verificacao_em_andamento', 'Já existe uma verificação em andamento.')
    const lote = Math.min(Math.max((Number.isInteger(limite) && limite) || config.monitoramento.lote, 1), config.monitoramento.lote)
    verificando = true
    const corte = config.agora() - config.monitoramento.intervaloHoras * 3_600_000
    const r = { verificados: 0, comNovidade: 0, falhas: 0, falhasPublicacoes: 0, publicacoesNaoConsultadas: 0, encerrados: 0, interrompidaPorLimite: false }
    let djenSuspenso = false, errosDjenSeguidos = 0
    const comNovidade = []
    try {
      const fila = db.prepare(`select * from monitorados where situacao = 'ativo' and (verificado_em is null or verificado_em <= ?)
        order by coalesce(verificado_em, 0), criado_em limit ?`).all(corte, lote)
      for (const l of fila) {
        // Uma linha com problema (ex.: não decifra) não pode travar a fila:
        // conta como falha, fica marcada e o ciclo segue.
        try {
          const autorizacao = buscarAutorizacao(l.autorizacao_id)
          if (autorizacao.situacao !== 'valida' || !autorizacao.escopos.includes('judicial')) {
            const motivo = autorizacao.situacao !== 'valida' ? `autorizacao_${autorizacao.situacao}` : 'fora_do_escopo'
            db.prepare("update monitorados set situacao = 'encerrado', motivo_encerramento = ?, encerrado_em = ? where id = ?").run(motivo, config.agora(), l.id)
            auditar(operador, 'monitoramento.encerrado', l.id, { motivo })
            r.encerrados++
            continue
          }
          const cnj = analisarNumeroCnj(decifrarJson(chaveCifra, l.numero, `monitorado:${l.id}:numero`))
          const { resultado, erro } = await emSegundoPlano(() => chamarDatajud(cnj, 'monitoramento'))
          if (erro) {
            r.falhas++
            db.prepare("update monitorados set verificado_em = ?, ultimo_erro = ? where id = ? and situacao = 'ativo'").run(config.agora(), erro, l.id)
            // Limite do DataJud: parar o ciclo em vez de insistir; o resto fica para o próximo.
            if (erro === 'limite_fornecedor') { r.interrompidaPorLimite = true; break }
            continue
          }
          // Novidade = andamento que não estava na verificação anterior, em qualquer
          // grau e com qualquer data (tribunais lançam andamentos retroativos).
          const chave = m => `${m.grau}|${m.data}|${m.codigo}|${m.nome}`
          const todos = resultado.registros.flatMap(g => g.movimentos.map(m => ({ ...m, grau: g.grau })))
          const anterior = l.estado ? decifrarJson(chaveCifra, l.estado, `monitorado:${l.id}:estado`) : null
          const conhecidos = new Set(anterior?.chaves ?? [])
          // Primeira verificação (ou estado gravado por versão sem a lista de
          // andamentos conhecidos) só registra a linha de base.
          const novosAndamentos = anterior === null || !Array.isArray(anterior.chaves) ? []
            : todos.filter(m => !conhecidos.has(chave(m))).sort((a, b) => (b.data || '').localeCompare(a.data || '')).slice(0, 100)
          // Publicações do diário (com PUBLICACOES_DJEN): chegam antes do DataJud e trazem o
          // texto da decisão. Falha do DJEN não derruba a verificação; fica para a próxima.
          let publicacoes = null, chavesLidas = [], erroDjen = null
          const vigente = () => { const x = db.prepare('select m.situacao, a.revogada_em, a.valida_ate from monitorados m join autorizacoes a on a.id = m.autorizacao_id where m.id = ?').get(l.id); return x && x.situacao === 'ativo' && !x.revogada_em && x.valida_ate >= hoje() }
          // O DataJud levou até minutos: sem autorização vigente, nada mais é pedido a terceiros.
          if (djen && config.publicacoes.ativo && !djenSuspenso && vigente()) {
            const inicio = Date.now()
            try {
              // A vigência é conferida de novo na hora em que a chamada sai da fila, não só ao entrar.
              const p = await emSegundoPlano(() => { if (!vigente()) throw new ErroFonte('nao_consultado'); return djen.publicacoesDoProcesso(cnj.digitos, { signal: AbortSignal.timeout(30000), maximo: config.publicacoes.maxPorProcesso, maxCaracteres: config.publicacoes.maxCaracteres, cpf: autorizacao._dados.cpf, nomes: [autorizacao._dados.nome] }) })
              publicacoes = p.publicacoes.map(x => ({ chave: x.chave, tipo: 'publicacao', data: x.data, nome: x.documento ?? x.tipo ?? 'Publicação', orgao: x.orgao, texto: x.texto, ...(x.cortado ? { cortado: true } : {}) }))
              chavesLidas = Array.isArray(p.chaves) ? p.chaves : publicacoes.map(x => x.chave)
              errosDjenSeguidos = 0
            } catch (e) {
              erroDjen = e instanceof ErroFonte ? e.codigo : 'erro_fornecedor'
              r.falhasPublicacoes++
              // Diário no limite ou fora do ar: não insistir neste ciclo (o limite é por IP e é dividido com as análises).
              if (erroDjen === 'limite_fornecedor' || ++errosDjenSeguidos >= 3) djenSuspenso = true
            }
            db.prepare('insert into chamadas_fornecedor (em, fonte, fornecedor, situacao, codigo_erro, duracao_ms, custo_centavos) values (?, ?, ?, ?, ?, ?, ?)')
              .run(config.agora(), 'monitoramento', 'djen', erroDjen ? 'falha' : 'ok', erroDjen, Date.now() - inicio, 0)
          } else if (djen && config.publicacoes.ativo && djenSuspenso) { erroDjen = 'nao_consultado'; r.publicacoesNaoConsultadas++ }
          // Chave antiga (hash do texto guardado): só para reconhecer o que versões anteriores já tinham visto.
          const chaveAntiga = x => `pub|${sha256(`${x.data}|${x.nome}|${x.texto}`).toString('hex').slice(0, 24)}`
          const conhecida = x => conhecidos.has(x.chave) || conhecidos.has(chaveAntiga(x))
          // Linha de base das publicações na primeira vez em que são lidas (inclusive em acompanhamento antigo).
          let novasPublicacoes = []
          // Estado gravado antes da chave estável: esta leitura vira a linha de base (a ocultação de CPF mudou o
          // texto guardado e o hash antigo deixaria publicações velhas voltarem como novidade).
          if (publicacoes && anterior?.comPublicacoes && anterior.chavesPub === 2) {
            // A mesma decisão em duas comunicações do mesmo ciclo conta uma vez.
            const textosVistos = new Set()
            const igual = x => `${x.data}|${x.nome}|${x.orgao}|${x.texto}`
            novasPublicacoes = publicacoes.filter(x => !conhecida(x) && !textosVistos.has(igual(x)) && textosVistos.add(igual(x))).map(({ chave: _c, ...x }) => x)
            // Novas além das que têm o texto guardado (só quando o estado já usa a chave estável).
            const comTexto = new Set(publicacoes.map(x => x.chave))
            const semTexto = chavesLidas.filter(c => !conhecidos.has(c) && !comTexto.has(c)).length
            if (semTexto) novasPublicacoes.push({ tipo: 'publicacao', data: null, nome: 'Outras publicações', orgao: null, texto: `Mais ${semTexto} publicação(ões) nova(s) no diário, sem o texto guardado aqui: consultar o processo.` })
          }
          const novos = [...novasPublicacoes, ...novosAndamentos]
          const gravou = transacao(db, () => {
            // A consulta leva até minutos: se nesse meio-tempo o acompanhamento foi
            // encerrado, a autorização revogada ou o titular eliminado, nada é gravado.
            const atual = db.prepare(`select m.situacao, a.revogada_em, a.valida_ate from monitorados m join autorizacoes a on a.id = m.autorizacao_id where m.id = ?`).get(l.id)
            if (!atual || atual.situacao !== 'ativo' || atual.revogada_em || atual.valida_ate < hoje()) return false
            if (novos.length) {
              const ev = db.prepare('insert into monitoramento_eventos (monitorado_id, em, novos, detalhe) values (?, ?, ?, ?)').run(l.id, config.agora(), novos.length, Buffer.alloc(0))
              const evId = Number(ev.lastInsertRowid)
              db.prepare('update monitoramento_eventos set detalhe = ? where id = ?').run(cifrarJson(chaveCifra, novos, `evento:${evId}`), evId)
            }
            // Diário não consultado neste ciclo (suspenso): volta à fila em 6 horas, não em um intervalo inteiro.
            // Vale para qualquer erro do diário, mas uma vez só: se o erro se repete, o item espera o intervalo normal
            // (cada volta reconsulta também o DataJud).
            const jaTinhaErro = String(l.ultimo_erro ?? '').startsWith('publicacoes:')
            const verificadoEm = erroDjen && !jaTinhaErro ? Math.min(config.agora(), corte + 6 * 3_600_000) : config.agora()
            db.prepare(`update monitorados set verificado_em = ?, ultimo_erro = ?, ultima_novidade_em = coalesce(?, ultima_novidade_em), estado = ? where id = ?`).run(
              verificadoEm, erroDjen ? `publicacoes:${erroDjen}` : null, novos.length ? config.agora() : null,
              // Conhecidos acumulam (até 6.000): se o DataJud devolver o processo vazio ou sem um
              // grau numa verificação, os andamentos antigos não voltam como novidade na seguinte.
              cifrarJson(chaveCifra, { ...resumoDatajud(resultado), ...(publicacoes || anterior?.comPublicacoes ? { comPublicacoes: true } : {}), ...(publicacoes || anterior?.chavesPub === 2 ? { chavesPub: 2 } : {}),
                chaves: chavesParaGuardar(chavesLidas, todos.map(chave), conhecidos) }, `monitorado:${l.id}:estado`), l.id)
            return true
          })
          if (!gravou) continue
          r.verificados++
          if (novos.length) { r.comNovidade++; comNovidade.push({ monitoradoId: l.id, autorizacaoId: l.autorizacao_id, novos: novos.length }) }
        } catch {
          r.falhas++
          try { db.prepare("update monitorados set verificado_em = ?, ultimo_erro = 'erro_interno' where id = ?").run(config.agora(), l.id) } catch { /* linha eliminada */ }
        }
      }
      const pendentes = db.prepare("select count(*) n from monitorados where situacao = 'ativo' and (verificado_em is null or verificado_em <= ?)").get(corte).n
      const aviso = comNovidade.length ? await avisar('monitoramento.novidade', { itens: comNovidade }) : null
      auditar(operador, 'monitoramento.verificado', null, { ...r, pendentes, ...(aviso ? { aviso } : {}) })
      return { ...r, pendentes, ...(aviso ? { aviso } : {}) }
    } finally {
      verificando = false
    }
  }

  function situacaoFontes() {
    return Object.fromEntries(FONTES.map(f => [f, fornecedores[f] ? fornecedores[f].nome : 'sem_integracao']))
  }

  return {
    registrarAutorizacao, obterAutorizacao, obterTermo, revogarAutorizacao,
    executarAnalise, obterAnalise, listarAnalises, obterDocumento, revisarAnalise, decidirIdentidade,
    dadosDoTitular, eliminarTitular, expurgar, recuperarInterrompidas, metricas, listarAuditoria, situacaoFontes,
    consultarProcesso,
    atualizarAndamentos, aguardarSegundoPlano, encerrar, retomarAndamentos,
    incluirMonitoramento, listarMonitoramento, obterMonitorado, encerrarMonitorado, verificarMonitoramento,
  }
}

module.exports = { criarServico, ErroServico }
