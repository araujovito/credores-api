'use strict'
// Adaptador genérico: chama um serviço HTTP que já responde no formato do
// contrato (útil para um intermediário próprio ou para testes de integração).
//
//   FONTE_<FONTE>=http-padrao
//   FONTE_<FONTE>_URL=https://...
//   FONTE_<FONTE>_TOKEN=...            (enviado como Bearer)
//
// Requisição: POST { fonte, cpf, nome, nascimento, nomeMae } + Idempotency-Key
// Resposta:   { dados, documentos: [{ tipo, nome, base64 }] }
const { exigirUrlSegura, requisitarJson } = require('./http')
const { ErroFonte } = require('./contrato')

function criar({ fonte, env }) {
  const prefixo = `FONTE_${fonte.toUpperCase()}`
  const url = exigirUrlSegura(env[`${prefixo}_URL`] || '', `${prefixo}_URL`)
  const token = env[`${prefixo}_TOKEN`]
  if (!token) throw new Error(`Defina ${prefixo}_TOKEN`)

  return {
    nome: `http-padrao:${url.host}`,
    async consultar({ cpf, nome, nascimento, nomeMae, idempotencia, signal }) {
      const r = await requisitarJson(url, {
        metodo: 'POST',
        cabecalhos: { authorization: `Bearer ${token}` },
        // Nascimento e nome da mãe só vão para as fontes que identificam a pessoa por eles.
        corpo: { fonte, cpf, nome, ...(['cadastro', 'criminal'].includes(fonte) ? { nascimento, nomeMae } : {}) },
        idempotencia, signal,
      })
      const documentos = Array.isArray(r?.documentos) ? r.documentos.map(d => {
        if (typeof d?.base64 !== 'string') throw new ErroFonte('documento_invalido')
        return { tipo: d.tipo, nome: d.nome, conteudo: Buffer.from(d.base64, 'base64') }
      }) : r?.documentos
      return { dados: r?.dados, documentos }
    },
  }
}

module.exports = { criar }
