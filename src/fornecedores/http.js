'use strict'
// Base para adaptadores HTTP de fornecedores reais: tempo limite, chave de
// idempotência, HTTPS obrigatório fora de localhost e erros sem dado pessoal.
const { ErroFonte } = require('./contrato')

function exigirUrlSegura(url, nomeVariavel) {
  let u
  try { u = new URL(url) } catch { throw new Error(`${nomeVariavel} não é uma URL válida`) }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error(`${nomeVariavel} precisa usar HTTPS`)
  return u
}

async function requisitar(url, { metodo = 'GET', cabecalhos = {}, corpo, idempotencia, signal } = {}) {
  let resposta
  try {
    resposta = await fetch(url, {
      method: metodo,
      headers: {
        accept: 'application/json',
        ...(corpo !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(idempotencia ? { 'idempotency-key': idempotencia } : {}),
        ...cabecalhos,
      },
      body: corpo !== undefined ? JSON.stringify(corpo) : undefined,
      signal,
      redirect: 'error',
    })
  } catch (e) {
    throw new ErroFonte(signal?.aborted ? 'tempo_esgotado' : 'falha_rede')
  }
  if (resposta.status === 404) throw new ErroFonte('sem_resultado')
  if (resposta.status === 401 || resposta.status === 403) throw new ErroFonte('credencial_recusada')
  if (resposta.status === 429) throw new ErroFonte('limite_fornecedor')
  if (!resposta.ok) throw new ErroFonte(`http_${resposta.status}`)
  return resposta
}

async function requisitarJson(url, opcoes) {
  const r = await requisitar(url, opcoes)
  try { return await r.json() } catch { throw new ErroFonte('resposta_invalida') }
}

async function requisitarBinario(url, opcoes, limiteBytes) {
  const r = await requisitar(url, { ...opcoes, cabecalhos: { accept: '*/*', ...(opcoes?.cabecalhos || {}) } })
  const bytes = Buffer.from(await r.arrayBuffer())
  if (bytes.length > limiteBytes) throw new ErroFonte('documento_invalido')
  return { tipo: (r.headers.get('content-type') || '').split(';')[0].trim(), conteudo: bytes }
}

module.exports = { exigirUrlSegura, requisitar, requisitarJson, requisitarBinario }
