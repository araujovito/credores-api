'use strict'
// Infosimples — dívidas públicas e trabalhistas (fonte: dividas).
//   receita-federal/pgfn/devedores : inscritos em dívida ativa da União e do FGTS
//   tribunal/tst/cndt               : débitos trabalhistas (Banco Nacional de Devedores Trabalhistas)
// As duas rodam em paralelo; se uma falhar, a outra vale e a falha aparece por parte.
//
//   FONTE_DIVIDAS=infosimples-dividas
//   INFOSIMPLES_TOKEN=...
const { ErroFonte } = require('./contrato')
const { criarCliente, isoDeBr, centavosDe, somaCustos } = require('./infosimples')

const texto = v => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : undefined)

function pgfnDe(r) {
  // 612 = "Nenhum devedor encontrado": resultado válido, não erro.
  if (r.code === 612 || !r.data.length) return { situacao: 'ok', consta: false }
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

function criar({ env }) {
  const cliente = criarCliente(env)
  const limiteMs = Number(env.TEMPO_LIMITE_MS_DIVIDAS || env.TEMPO_LIMITE_MS || 60000)
  return {
    nome: 'infosimples-dividas',
    async consultar({ cpf, signal }) {
      const partes = await Promise.allSettled([
        cliente.chamar('receita-federal/pgfn/devedores', { cpf }, { signal, limiteMs, aceitar: [612] }),
        cliente.chamar('tribunal/tst/cndt', { cpf }, { signal, limiteMs }),
      ])
      const custos = partes.map(p => (p.status === 'fulfilled' ? p.value.custoCentavos : p.reason?.custoCentavos))
      const ler = (p, f) => {
        if (p.status === 'rejected') return { situacao: 'falha', erro: p.reason instanceof ErroFonte ? p.reason.codigo : 'erro_fornecedor' }
        try { return f(p.value) } catch (e) { return { situacao: 'falha', erro: e.codigo || 'resposta_invalida' } }
      }
      const pgfn = ler(partes[0], pgfnDe)
      const trabalhista = ler(partes[1], trabalhistaDe)
      if (pgfn.situacao === 'falha' && trabalhista.situacao === 'falha') {
        const e = new ErroFonte(pgfn.erro === trabalhista.erro ? pgfn.erro : 'fontes_indisponiveis')
        e.custoCentavos = somaCustos(...custos)
        throw e
      }
      const documentos = partes[1].status === 'fulfilled' ? await cliente.comprovante(partes[1].value.j, 'cndt', signal) : []
      return { dados: { pgfn, trabalhista }, documentos, custoCentavos: somaCustos(...custos) }
    },
  }
}

module.exports = { criar }
