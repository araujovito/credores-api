'use strict'
// Infosimples — Receita Federal / CPF (fonte: cadastro). Serviço: receita-federal/cpf
// Alternativa ao Serpro sem contrato próprio. Exige CPF e data de nascimento.
//
//   FONTE_CADASTRO=infosimples-receita-cpf
//   INFOSIMPLES_TOKEN=...
const { ErroFonte } = require('./contrato')
const { criarCliente, isoDeBr } = require('./infosimples')

const titulo = s => String(s || '').toLowerCase().replace(/(^|\s)\S/g, c => c.toUpperCase())

function criar({ env }) {
  const cliente = criarCliente(env)
  const limitePadraoMs = Number(env.TEMPO_LIMITE_MS_CADASTRO || 90000)
  return {
    nome: 'infosimples-receita-cpf',
    async consultar({ cpf, nascimento, signal, limiteMs = limitePadraoMs }) {
      if (!nascimento) throw new ErroFonte('nascimento_obrigatorio')
      const r = await cliente.chamar('receita-federal/cpf', { cpf, birthdate: nascimento }, { signal, limiteMs })
      const d = r.data[0]
      const nasc = isoDeBr(d?.normalizado_data_nascimento || d?.data_nascimento)
      if (!d || typeof d.nome !== 'string' || !d.nome.trim() || !nasc || typeof d.situacao_cadastral !== 'string') throw new ErroFonte('resposta_invalida')
      if (d.normalizado_cpf && d.normalizado_cpf !== cpf) throw new ErroFonte('resposta_invalida')
      const anoObito = Number(d.normalizado_ano_obito) || null
      return {
        dados: {
          nome: d.nome.trim(),
          nascimento: nasc,
          situacao: titulo(d.situacao_cadastral),
          ...(d.nome_social ? { nomeSocial: d.nome_social } : {}),
          ...(isoDeBr(d.data_inscricao) ? { inscricao: isoDeBr(d.data_inscricao) } : {}),
          ...(anoObito ? { anoObito } : {}),
          ...(d.consulta_comprovante ? { codigoComprovante: String(d.consulta_comprovante) } : {}),
        },
        documentos: await cliente.comprovante(r.j, 'comprovante-cpf', signal),
        custoCentavos: r.custoCentavos ?? undefined,
      }
    },
  }
}

module.exports = { criar }
