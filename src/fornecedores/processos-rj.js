'use strict'
// Processos no RJ (fonte: judicial) — construção própria, sem fornecedor de
// base processual. Junta, em paralelo:
//
//   Pelo CPF (Infosimples, ~R$ 0,26 cada):
//     TJRJ  tribunal/tjrj/processo-eproc   lista de processos no eproc
//     TRF2  tribunal/trf2/processo-eproc   lista de processos no eproc (Justiça Federal RJ/ES)
//     TRT1  tribunal/trt1/ceat             só a certidão: "tem ou não tem ação"; não traz a lista
//                                          (para a lista, inclua TRT1 na busca pelo nome)
//
//   Opcionais, pelo CPF, como "consta / não consta":
//     CNIA  cnj/improbidade (Infosimples)  cadastro de improbidade e inelegibilidade do CNJ
//     TCU   webservice público do TCU      inabilitados, inidôneos, contas irregulares e contas
//                                          irregulares com implicação eleitoral (gratuito, sem chave)
//
//   Pelo nome (DJEN, gratuito; desligado por padrão):
//     TJRJ e TRE-RJ                        processos com publicação no diário, inclusive
//                                          os dos sistemas antigos do TJRJ; exige conferir homônimo
//
//   FONTE_JUDICIAL=processos-rj
//   INFOSIMPLES_TOKEN=...
//   PROCESSOS_RJ_CPF=TJRJ,TRF2,TRT1           (padrão: os três)
//   PROCESSOS_RJ_DJEN=TJRJ,TRE-RJ             (padrão: vazio = DJEN desligado; aceita TRT1)
//   PROCESSOS_RJ_DJEN=BRASIL                  (uma consulta só, em todos os tribunais do diário; mais homônimos)
//   TEMPO_LIMITE_MS_JUDICIAL=90000            (recomendado: a Infosimples leva de 15 a 40 s)
//
// Uma parte que falha não derruba as outras: ela aparece em "cobertura" com o
// código do erro e o resultado sai com completo=false. Só quando todas falham
// a fonte inteira vira falha.
const { criarCliente, isoDeBr, somaCustos } = require('./infosimples')
const { ErroFonte } = require('./contrato')
const { criarDjen, exigirTribunaisPermitidos } = require('../djen')
const { chaveNome } = require('../cpf')
const { requisitarJson, exigirUrlSegura } = require('./http')

const CADASTROS = ['CNIA', 'TCU']
const LISTAS_TCU = { inabilitados: 'responsaveis-inabilitados', inidoneos: 'responsaveis-inidoneos', contasIrregulares: 'responsaveis-contas-irregulares', finsEleitorais: 'responsaveis-fins-eleitorais' }

const SERVICOS_CPF = {
  TJRJ: { servico: 'tribunal/tjrj/processo-eproc', lista: 'lista_processos' },
  TRF2: { servico: 'tribunal/trf2/processo-eproc', lista: 'processos_lista' },
}
const texto = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

// "50012341220248190001" ou já com máscara -> "5001234-12.2024.8.19.0001"
function mascaraCnj(v) {
  const d = String(v ?? '').replace(/\D/g, '')
  if (d.length !== 20) return texto(String(v ?? ''), 50)
  return `${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}.${d[13]}.${d.slice(14, 16)}.${d.slice(16)}`
}

// autor/reu chegam como texto, lista de textos ou lista de objetos com nome.
const nomesDe = v => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v])
  .flatMap(x => (typeof x === 'string' ? x.slice(0, 4000).split(/;|\n|\be outros?\b/i).map(y => y.trim()) : [x?.nome]))
  .map(n => texto(n)).filter(Boolean)

// A busca foi pelo CPF: o processo é do titular. O polo vem do nome dele
// entre autores e réus; se o nome não aparece (ex.: nome abreviado), fica
// "Não identificado" e o nome do processo não vira parteNome.
function converterItemCpf(item, tribunal, nomesTitular) {
  const numeroCnj = mascaraCnj(item?.numero_processo)
  if (!numeroCnj) return null
  const alvos = new Set([nomesTitular].flat().map(chaveNome))
  const autor = nomesDe(item.autor).find(n => alvos.has(chaveNome(n)))
  const reu = nomesDe(item.reu).find(n => alvos.has(chaveNome(n)))
  const ultimo = texto(item.ultimo_evento)
  return {
    numeroCnj,
    tribunal,
    polo: autor ? 'Autor' : reu ? 'Réu' : 'Não identificado',
    ...(texto(item.assunto) ? { classe: texto(item.assunto) } : {}),
    ...(ultimo ? { situacao: `Último evento: ${ultimo}`.slice(0, 300) } : {}),
    ...((autor || reu) ? { parteNome: autor || reu } : {}),
    identificadoPor: 'cpf',
  }
}

function listaConfigurada(valor, padrao) {
  if (valor === undefined) return padrao
  return String(valor).split(',').map(s => s.trim().toUpperCase()).filter(Boolean)
}

function criar({ env }) {
  const porCpf = listaConfigurada(env.PROCESSOS_RJ_CPF, ['TJRJ', 'TRF2', 'TRT1'])
  const baseTcu = porCpf.includes('TCU') ? exigirUrlSegura(env.TCU_URL || 'https://certidoes.apps.tcu.gov.br', 'TCU_URL') : null
  for (const t of porCpf) if (!SERVICOS_CPF[t] && !['TRT1', 'CNIA', 'TCU'].includes(t)) throw new Error(`PROCESSOS_RJ_CPF: tribunal sem serviço por CPF: ${t}`)
  const porNome = exigirTribunaisPermitidos(listaConfigurada(env.PROCESSOS_RJ_DJEN, []))
  if (porNome.includes('BRASIL') && porNome.length > 1) throw new Error('PROCESSOS_RJ_DJEN: BRASIL já cobre todos os tribunais; use sozinho')
  if (porNome.length > 8) throw new Error('PROCESSOS_RJ_DJEN: no máximo 8 tribunais (o diário aceita 20 requisições por janela); para mais, use BRASIL')
  if (!porCpf.length && !porNome.length) throw new Error('PROCESSOS_RJ_CPF e PROCESSOS_RJ_DJEN vazios: nada a consultar')
  const cliente = porCpf.length ? criarCliente(env) : null
  const djen = porNome.length ? criarDjen(env) : null
  const limitePadraoMs = Number(env.TEMPO_LIMITE_MS_JUDICIAL || 90000)

  const invalida = r => Object.assign(new ErroFonte('resposta_invalida'), Number.isSafeInteger(r.custoCentavos) ? { custoCentavos: r.custoCentavos } : {})

  async function listaPorCpf(tribunal, cpf, nomes, signal, limiteMs) {
    const { servico, lista } = SERVICOS_CPF[tribunal]
    const r = await cliente.chamar(servico, { cpf }, { signal, limiteMs, aceitar: [612] })
    // Só o 612 significa "nenhum processo". Um 200 sem a lista esperada é resposta
    // fora do formato: tratar como vazio daria um falso "nada consta" (e já foi cobrado).
    const itens = r.code === 612 ? [] : r.data[0]?.[lista]
    if (!Array.isArray(itens)) throw invalida(r)
    return { processos: itens.map(i => converterItemCpf(i, tribunal, nomes)).filter(Boolean), custoCentavos: r.custoCentavos }
  }

  async function certidaoTrt1(cpf, signal, limiteMs) {
    const r = await cliente.chamar('tribunal/trt1/ceat', { cpf }, { signal, limiteMs })
    const d = r.data[0] || {}
    if (typeof d.conseguiu_emitir_certidao_negativa !== 'boolean') throw invalida(r)
    const documentos = await cliente.comprovante(r.j, 'certidao-trt1', signal)
    return {
      certidao: {
        consta: !d.conseguiu_emitir_certidao_negativa,
        ...(texto(d.numero_certidao, 50) ? { numero: texto(d.numero_certidao, 50) } : {}),
        ...(isoDeBr(d.data_expedicao) ? { emitidaEm: isoDeBr(d.data_expedicao) } : {}),
        ...(isoDeBr(d.data_validade) ? { validaAte: isoDeBr(d.data_validade) } : {}),
        ...(texto(d.codigo_autenticidade, 100) ? { codigoValidacao: texto(d.codigo_autenticidade, 100) } : {}),
      },
      documentos,
      custoCentavos: r.custoCentavos,
    }
  }

  // Cadastro Nacional de Condenações por Improbidade e Inelegibilidade (CNJ):
  // não é tribunal, mas responde pelo CPF "consta / não consta", como uma certidão.
  async function certidaoCnia(cpf, signal, limiteMs) {
    const r = await cliente.chamar('cnj/improbidade', { cpf }, { signal, limiteMs })
    const d = r.data[0] || {}
    if (typeof d.certidao_negativa !== 'boolean') throw invalida(r)
    const n = typeof d.registros === 'string' && /^\d+$/.test(d.registros) ? Number(d.registros) : d.registros
    const registros = Number.isInteger(n) ? n : Array.isArray(d.registros_lista) ? d.registros_lista.length : 0
    // "Negativa" com registros (ou positiva e negativa ao mesmo tempo) é contradição: não se escolhe um lado.
    if ((d.certidao_negativa && registros > 0) || d.certidao_positiva === d.certidao_negativa) throw invalida(r)
    return { certidao: { consta: !d.certidao_negativa }, quantidade: registros, documentos: await cliente.comprovante(r.j, 'certidao-cnia', signal), custoCentavos: r.custoCentavos }
  }
  // TCU: quatro listas públicas, filtradas pelo CPF no corpo do pedido. O serviço
  // devolve a LISTA INTEIRA quando o filtro não é reconhecido: por isso cada
  // registro devolvido precisa ser do CPF pedido, senão a resposta é recusada
  // (nunca vira "consta"). O serviço aceita o CPF com ou sem pontuação (conferido).

  async function certidaoTcu(cpf, signal) {
    if (!/^\d{11}$/.test(cpf)) throw new ErroFonte('resposta_invalida')
    // As quatro listas são independentes: a falha de uma não apaga o registro achado em outra.
    const respostas = await Promise.allSettled(Object.entries(LISTAS_TCU).map(async ([nome, caminho]) => {
      // A lista filtrada por CPF é pequena; resposta grande é a lista inteira (filtro ignorado) e é recusada cedo.
      const j = await requisitarJson(new URL(`/api/publico/${caminho}`, baseTcu), { metodo: 'POST', corpo: { cpf }, cabecalhos: { 'user-agent': 'credores-api/1.0' }, signal, limiteBytes: 512 * 1024 })
      if (!Array.isArray(j) || j.some(x => String(x?.numeroRegistro ?? '').replace(/\D/g, '').padStart(11, '0') !== cpf)) throw new ErroFonte('resposta_invalida')
      return [nome, j.length]
    }))
    const listas = respostas.filter(x => x.status === 'fulfilled').map(x => x.value)
    const falhas = respostas.filter(x => x.status === 'rejected')
    const comRegistro = listas.filter(([, n]) => n > 0)
    // Nenhum registro e alguma lista sem resposta: não dá para dizer "nada consta".
    if (falhas.length && !comRegistro.length) throw falhas[0].reason
    return { certidao: { consta: comRegistro.length > 0, ...(comRegistro.length ? { listas: comRegistro.map(([nome]) => nome) } : {}), ...(falhas.length ? { listasNaoConsultadas: falhas.length } : {}) }, quantidade: comRegistro.reduce((s, [, n]) => s + n, 0), documentos: [], custoCentavos: 0 }
  }
  const certidoes = { TRT1: certidaoTrt1, CNIA: certidaoCnia, TCU: certidaoTcu }

  return {
    nome: 'processos-rj',
    // nomes: grafias do titular (a do termo e, quando o serviço tem, a da
    // Receita). O DJEN é consultado com cada grafia diferente, no máximo duas.
    async consultar({ cpf, nome, nomes, signal, limiteMs = limitePadraoMs }) {
      const todas = [...new Map([nome, ...(nomes || [])].filter(Boolean).map(n => [chaveNome(n), n])).values()]
      // Grafia de uma palavra só não serve para busca por nome; se houver outra com duas ou mais, ela é usada.
      const buscaveis = todas.filter(n => chaveNome(n).split(' ').length >= 2)
      const grafias = (buscaveis.length ? buscaveis : todas).slice(0, 2)
      async function porNomeNoDjen(tribunal) {
        const partes = []
        // Com duas grafias, as páginas são divididas; se a segunda falhar, fica o que a primeira achou, como incompleto.
        for (const g of grafias) {
          try { partes.push(await djen.buscarPorNome(g, tribunal, { signal, aceitos: grafias, tetoPaginas: Math.max(1, Math.floor(8 / (grafias.length * porNome.length))) })) } catch (e) {
            if (!partes.length) throw e
            partes.push({ completo: false, processos: [] })
          }
        }
        const juntos = new Map()
        for (const p of partes.flatMap(x => x.processos)) {
          const a = juntos.get(p.numeroCnj)
          // Mesma preferência da leitura: publicação do tribunal de origem vence a de tribunal superior; depois, a mais recente.
          if (!a || Number(p.daOrigem) > Number(a.daOrigem) || (Number(p.daOrigem) === Number(a.daOrigem) && (a.ultimaPublicacao || '') < (p.ultimaPublicacao || ''))) juntos.set(p.numeroCnj, p)
        }
        return { completo: partes.every(x => x.completo), processos: [...juntos.values()].map(({ daOrigem, ...p }) => p) }
      }
      const tarefas = [
        ...porCpf.map(t => ({ tribunal: t, meio: certidoes[t] ? 'certidao' : 'cpf', fazer: () => (certidoes[t] ? certidoes[t](cpf, signal, limiteMs) : listaPorCpf(t, cpf, grafias, signal, limiteMs)) })),
        ...porNome.map(t => ({ tribunal: t, meio: 'nome', fazer: () => porNomeNoDjen(t) })),
      ]
      const resultados = await Promise.allSettled(tarefas.map(t => t.fazer()))

      const processos = new Map()
      const cobertura = []
      const documentos = []
      const custos = []
      let completo = true
      tarefas.forEach((t, i) => {
        const r = resultados[i]
        if (r.status === 'rejected') {
          // Cadastro de sanção (CNIA, TCU) não é lista de processos: a falha aparece na cobertura, sem tornar a lista incompleta.
          if (!CADASTROS.includes(t.tribunal)) completo = false
          if (Number.isSafeInteger(r.reason?.custoCentavos)) custos.push(r.reason.custoCentavos)
          cobertura.push({ tribunal: t.tribunal, meio: t.meio, situacao: 'falha', erro: r.reason instanceof ErroFonte ? r.reason.codigo : 'erro_fornecedor' })
          return
        }
        const v = r.value
        if (Number.isSafeInteger(v.custoCentavos)) custos.push(v.custoCentavos)
        if (t.meio === 'certidao') {
          documentos.push(...v.documentos)
          cobertura.push({ tribunal: t.tribunal, meio: t.meio, situacao: 'ok', certidao: v.certidao, ...(Number.isInteger(v.quantidade) ? { quantidade: v.quantidade } : {}) })
          return
        }
        if (v.completo === false) completo = false
        cobertura.push({ tribunal: t.tribunal, meio: t.meio, situacao: 'ok', quantidade: v.processos.length, ...(v.completo === false ? { completo: false } : {}) })
        for (const p of v.processos) {
          const chave = p.numeroCnj.replace(/\D/g, '')
          const anterior = processos.get(chave)
          // O mesmo processo achado pelo CPF e pelo nome fica como "cpf".
          if (!anterior) processos.set(chave, { ...p, origens: [t.meio] })
          else if (!anterior.origens.includes(t.meio)) {
            anterior.origens.push(t.meio)
            // Polo e nome da parte: o CPF nem sempre identifica o lado; aí vale o que o diário informou.
            const [doCpf, doNome] = p.identificadoPor === 'cpf' ? [p, anterior] : [anterior, p]
            const semPolo = !['Autor', 'Réu'].includes(doCpf.polo) && ['Autor', 'Réu'].includes(doNome.polo)
            processos.set(chave, { ...(p.identificadoPor === 'cpf' ? { ...anterior, ...p } : anterior), ...(semPolo ? { polo: doNome.polo, ...(doNome.parteNome ? { parteNome: doNome.parteNome } : {}) } : {}), origens: anterior.origens })
          }
        }
      })

      if (cobertura.every(c => c.situacao === 'falha')) {
        const erro = new ErroFonte(cobertura[0].erro)
        if (custos.length) erro.custoCentavos = custos.reduce((a, b) => a + b, 0)
        throw erro
      }
      const custoCentavos = somaCustos(...custos)
      return {
        dados: { completo, processos: [...processos.values()], cobertura },
        documentos,
        ...(custoCentavos !== undefined ? { custoCentavos } : {}),
      }
    },
  }
}

module.exports = { criar, mascaraCnj, converterItemCpf }
