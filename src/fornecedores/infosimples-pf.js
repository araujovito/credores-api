'use strict'
// Infosimples — Antecedentes Criminais / Polícia Federal / Emitir (fonte: criminal).
// Serviço: antecedentes-criminais/pf/emit
//
//   FONTE_CRIMINAL=infosimples-pf
//   INFOSIMPLES_TOKEN=...
//   TEMPO_LIMITE_MS_CRIMINAL=90000      (a emissão pode passar de 30 s)
const { ErroFonte } = require('./contrato')
const { criarCliente, isoDeBr } = require('./infosimples')

const ABRANGENCIA = 'Polícia Federal (SINIC): condenações com trânsito em julgado'

function criar({ env }) {
  // INFOSIMPLES_URL (antigo) aponta direto para o serviço; mantido para compatibilidade.
  const envCliente = env.INFOSIMPLES_URL
    ? { ...env, INFOSIMPLES_BASE_URL: env.INFOSIMPLES_URL.replace(/antecedentes-criminais\/pf\/emit\/?$/, '') }
    : env
  const cliente = criarCliente(envCliente)
  const limitePadraoMs = Number(env.TEMPO_LIMITE_MS_CRIMINAL || 90000)

  return {
    nome: 'infosimples-pf',
    async consultar({ cpf, nome, nascimento, nomeMae, ufNascimento, signal, limiteMs = limitePadraoMs }) {
      // A chamada pode ser cobrada: não chama sem os dados que a PF exige.
      if (!nascimento) throw new ErroFonte('nascimento_obrigatorio')
      // Teste real (18/12/2026): sem nome da mãe a PF recusou e a chamada foi cobrada.
      if (!nomeMae) throw new ErroFonte('nome_mae_obrigatorio')

      let r
      try {
        r = await cliente.chamar('antecedentes-criminais/pf/emit',
          { nome, birthdate: nascimento, cpf, nome_mae: nomeMae, uf_nascimento: ufNascimento }, { signal, limiteMs })
      } catch (e) {
        // 620: "entre em contato com um posto de atendimento" — certidão não emitida online.
        if (e.codigoFonte !== 620) throw e
        return {
          dados: { resultado: 'nao_emitida', abrangencia: ABRANGENCIA, emitidaEm: new Date().toISOString().slice(0, 10) },
          documentos: [], custoCentavos: e.custoCentavos ?? undefined,
        }
      }
      const d = r.data[0]
      const emitidaEm = isoDeBr(d?.emissao_data)
      if (!d || typeof d.conseguiu_emitir_certidao_negativa !== 'boolean' || !emitidaEm) throw new ErroFonte('resposta_invalida')
      return {
        dados: {
          // Não emitir a negativa NÃO quer dizer que consta registro (documentação da fonte).
          resultado: d.conseguiu_emitir_certidao_negativa ? 'nada_consta' : 'nao_emitida',
          abrangencia: ABRANGENCIA,
          emitidaEm,
          ...(d.certidao_codigo || d.numero ? { codigoValidacao: String(d.certidao_codigo || d.numero) } : {}),
          ...(isoDeBr(d.validade_data) ? { validaAte: isoDeBr(d.validade_data) } : {}),
          ...(typeof d.mensagem === 'string' ? { mensagem: d.mensagem.slice(0, 1000) } : {}),
        },
        documentos: await cliente.comprovante(r.j, 'certidao-pf', signal),
        custoCentavos: r.custoCentavos ?? undefined,
      }
    },
  }
}

module.exports = { criar }
