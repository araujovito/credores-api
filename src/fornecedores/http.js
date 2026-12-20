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

async function requisitar(url, { metodo = 'GET', cabecalhos = {}, corpo, idempotencia, signal, aceitar = [], corpoBruto, seguirRedirecionamento = false } = {}) {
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
      body: corpoBruto ?? (corpo !== undefined ? JSON.stringify(corpo) : undefined),
      signal,
      // Por padrão não segue redirecionamento (credenciais não vazam para outro host).
      redirect: seguirRedirecionamento ? 'follow' : 'error',
    })
  } catch (e) {
    throw new ErroFonte(signal?.aborted ? 'tempo_esgotado' : 'falha_rede')
  }
  if (aceitar.includes(resposta.status)) return resposta
  if (resposta.status === 404) throw new ErroFonte('sem_resultado')
  if (resposta.status === 402) throw new ErroFonte('sem_saldo')
  if (resposta.status === 401 || resposta.status === 403) throw new ErroFonte('credencial_recusada')
  if (resposta.status === 429) throw new ErroFonte('limite_fornecedor')
  if (!resposta.ok) throw new ErroFonte(`http_${resposta.status}`)
  return resposta
}

// Lê o corpo em partes e desiste ao passar do limite: uma resposta gigante
// (erro do fornecedor ou ataque) não pode esgotar a memória.
const LIMITE_JSON_BYTES = 20 * 1024 * 1024
async function lerCorpoLimitado(r, limiteBytes, erro) {
  if (Number(r.headers.get('content-length')) > limiteBytes) throw new ErroFonte(erro)
  if (!r.body) return Buffer.alloc(0)
  const partes = []
  let total = 0
  for await (const parte of r.body) {
    total += parte.length
    if (total > limiteBytes) { try { await r.body.cancel() } catch { /* já encerrado */ } throw new ErroFonte(erro) }
    partes.push(parte)
  }
  return Buffer.concat(partes)
}

async function lerJson(r) {
  let texto
  try { texto = (await lerCorpoLimitado(r, LIMITE_JSON_BYTES, 'resposta_invalida')).toString('utf8') } catch (e) {
    throw e instanceof ErroFonte ? e : new ErroFonte('resposta_invalida')
  }
  try { return JSON.parse(texto) } catch { throw new ErroFonte('resposta_invalida') }
}

async function requisitarJson(url, opcoes) {
  return lerJson(await requisitar(url, opcoes))
}

async function requisitarBinario(url, opcoes, limiteBytes) {
  const r = await requisitar(url, { ...opcoes, cabecalhos: { accept: '*/*', ...(opcoes?.cabecalhos || {}) } })
  let bytes
  try { bytes = await lerCorpoLimitado(r, limiteBytes, 'documento_invalido') } catch (e) {
    throw e instanceof ErroFonte ? e : new ErroFonte('falha_rede')
  }
  return { tipo: (r.headers.get('content-type') || '').split(';')[0].trim(), conteudo: bytes }
}

// Endereço que veio de dentro de uma resposta (ex.: link do comprovante) não é
// confiável: só HTTPS, nunca a própria máquina nem rede interna, e cada
// redirecionamento passa pela mesma conferência. permitirLocal existe para os
// testes, quando o próprio fornecedor configurado é local.
const INTERNO = /^(localhost|.*\.local|.*\.internal|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[)/i
async function baixarDeUrlExterna(url, { signal, permitirLocal = false } = {}, limiteBytes) {
  let atual = String(url)
  for (let salto = 0; salto < 4; salto++) {
    let u
    try { u = new URL(atual) } catch { throw new ErroFonte('documento_invalido') }
    if (!permitirLocal && (u.protocol !== 'https:' || INTERNO.test(u.hostname))) throw new ErroFonte('documento_invalido')
    if (permitirLocal && !['https:', 'http:'].includes(u.protocol)) throw new ErroFonte('documento_invalido')
    let r
    try { r = await fetch(u, { headers: { accept: '*/*' }, signal, redirect: 'manual' }) } catch { throw new ErroFonte(signal?.aborted ? 'tempo_esgotado' : 'falha_rede') }
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { atual = new URL(r.headers.get('location'), u).href; continue }
    if (!r.ok) throw new ErroFonte(`http_${r.status}`)
    const conteudo = await lerCorpoLimitado(r, limiteBytes, 'documento_invalido')
    return { tipo: (r.headers.get('content-type') || '').split(';')[0].trim(), conteudo }
  }
  throw new ErroFonte('documento_invalido')
}

module.exports = { baixarDeUrlExterna, exigirUrlSegura, requisitar, requisitarJson, requisitarBinario, lerJson }
