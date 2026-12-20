'use strict'
// Infosimples — dívidas públicas e trabalhistas (fonte: dividas).
//   receita-federal/pgfn/devedores : inscritos em dívida ativa da União e do FGTS
//   tribunal/tst/cndt               : débitos trabalhistas (Banco Nacional de Devedores Trabalhistas)
//   pge/rj/divida-ativa             : dívida ativa do Estado do RJ (opcional: DIVIDAS_PGE_RJ=ativado)
// Rodam em paralelo; se uma falhar, as outras valem e a falha aparece por parte.
//
//   FONTE_DIVIDAS=infosimples-dividas
//   INFOSIMPLES_TOKEN=...
const { ErroFonte } = require('./contrato')
const { criarCliente, isoDeBr, centavosDe, somaCustos } = require('./infosimples')

const texto = v => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : undefined)

const objetos = lista => Array.isArray(lista) && lista.length > 0 && lista.every(d => d && typeof d === 'object' && !Array.isArray(d))

function pgfnDe(r) {
  // 612 = "Nenhum devedor encontrado": resultado válido, não erro.
  // Só o 612 é "nada consta": 200 sem dados é resposta fora do formato, não negativa.
  if (r.code === 612) return { situacao: 'ok', consta: false }
  if (!objetos(r.data)) throw new ErroFonte('resposta_invalida')
  const d = r.data[0]
  const total = centavosDe(d.total_divida)
  return {
    situacao: 'ok', consta: true,
    totalCentavos: total,
    tributarioCentavos: centavosDe(d.total_tributario),
    naoTributarioCentavos: centavosDe(d.total_nao_tributario),
    ...(Array.isArray(d.naturezas_debitos) ? { naturezas: d.naturezas_debitos.map(n => (typeof n === 'string' ? n : JSON.stringify(n)).slice(0, 300)).slice(0, 50) } : {}),
  }
}

function trabalhistaDe(r) {
  const d = r.data[0]
  if (!d || typeof d.consta !== 'boolean') throw new ErroFonte('resposta_invalida')
  const processos = (Array.isArray(d.processos_encontrados) ? d.processos_encontrados : [])
    .map(p => texto(typeof p === 'string' ? p : p?.numero || p?.processo || p?.numero_processo))
    .filter(Boolean).slice(0, 500)
  const total = Number.parseInt(d.total_de_processos, 10)
  return {
    situacao: 'ok', consta: d.consta,
    totalProcessos: Number.isInteger(total) ? total : processos.length,
    processos,
    ...(texto(d.certidao_codigo) ? { certidao: texto(d.certidao_codigo) } : {}),
    ...(isoDeBr(d.validade_data) ? { validaAte: isoDeBr(d.validade_data) } : {}),
  }
}

// Dívida ativa do Estado do RJ. 612 = nada encontrado. O formato da resposta
// positiva ainda não foi visto em consulta real (só o "nada consta"): fica a
// quantidade de registros e o comprovante; os valores são lidos se vierem em
// campos de nome previsível, e conferidos no comprovante.
function estadualRjDe(r) {
  if (r.code === 612) return { situacao: 'ok', consta: false }
  if (!objetos(r.data)) throw new ErroFonte('resposta_invalida')
  const valores = r.data.map(d => centavosDe(d?.valor_total ?? d?.valor_atualizado ?? d?.valor)).filter(Number.isSafeInteger)
  return { situacao: 'ok', consta: true, registros: r.data.length, ...(valores.length === r.data.length ? { totalCentavos: valores.reduce((a, b) => a + b, 0) } : {}) }
}

function criar({ env }) {
  if (!['ativado', 'desativado', undefined, ''].includes(env.DIVIDAS_PGE_RJ)) throw new Error('DIVIDAS_PGE_RJ deve ser ativado ou desativado')
  const comPgeRj = env.DIVIDAS_PGE_RJ === 'ativado'
  const cliente = criarCliente(env)
  const limitePadraoMs = Number(env.TEMPO_LIMITE_MS_DIVIDAS || 90000)
  return {
    nome: 'infosimples-dividas',
    // limiteMs vem do serviço (TEMPO_LIMITE_MS_DIVIDAS, padrão 90 s): é o tempo pedido à Infosimples.
    async consultar({ cpf, signal, limiteMs = limitePadraoMs }) {
      const partes = await Promise.allSettled([
        cliente.chamar('receita-federal/pgfn/devedores', { cpf }, { signal, limiteMs, aceitar: [612] }),
        cliente.chamar('tribunal/tst/cndt', { cpf }, { signal, limiteMs }),
        ...(comPgeRj ? [cliente.chamar('pge/rj/divida-ativa', { cpf }, { signal, limiteMs, aceitar: [612] })] : []),
      ])
      const custos = partes.map(p => (p.status === 'fulfilled' ? p.value.custoCentavos : p.reason?.custoCentavos))
      const ler = (p, f) => {
        if (p.status === 'rejected') return { situacao: 'falha', erro: p.reason instanceof ErroFonte ? p.reason.codigo : 'erro_fornecedor' }
        try { return f(p.value) } catch (e) { return { situacao: 'falha', erro: e.codigo || 'resposta_invalida' } }
      }
      const pgfn = ler(partes[0], pgfnDe)
      const trabalhista = ler(partes[1], trabalhistaDe)
      const estadualRj = comPgeRj ? ler(partes[2], estadualRjDe) : null
      const todas = [pgfn, trabalhista, ...(estadualRj ? [estadualRj] : [])]
      if (todas.every(p => p.situacao === 'falha')) {
        const e = new ErroFonte(todas.every(p => p.erro === pgfn.erro) ? pgfn.erro : 'fontes_indisponiveis')
        e.custoCentavos = somaCustos(...custos)
        throw e
      }
      const documentos = [
        ...(partes[1].status === 'fulfilled' ? await cliente.comprovante(partes[1].value.j, 'cndt', signal) : []),
        ...(estadualRj?.consta ? await cliente.comprovante(partes[2].value.j, 'divida-ativa-rj', signal) : []),
      ]
      return { dados: { pgfn, trabalhista, ...(estadualRj ? { estadualRj } : {}) }, documentos, custoCentavos: somaCustos(...custos) }
    },
  }
}

module.exports = { criar }
