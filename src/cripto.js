'use strict'
const crypto = require('node:crypto')

const VERSAO = 1

// AES-256-GCM. O "contexto" (ex.: "analise:<id>") entra como dado associado:
// um texto cifrado copiado para outra linha do banco deixa de abrir.
function cifrar(chave, bytes, contexto) {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv('aes-256-gcm', chave, iv)
  c.setAAD(Buffer.from(contexto))
  const dados = Buffer.concat([c.update(bytes), c.final()])
  return Buffer.concat([Buffer.from([VERSAO]), iv, c.getAuthTag(), dados])
}

function decifrar(chave, blob, contexto) {
  const b = Buffer.from(blob)
  if (b[0] !== VERSAO) throw new Error('Versão de cifra desconhecida')
  const d = crypto.createDecipheriv('aes-256-gcm', chave, b.subarray(1, 13))
  d.setAAD(Buffer.from(contexto))
  d.setAuthTag(b.subarray(13, 29))
  return Buffer.concat([d.update(b.subarray(29)), d.final()])
}

const cifrarJson = (chave, valor, contexto) => cifrar(chave, Buffer.from(JSON.stringify(valor)), contexto)
const decifrarJson = (chave, blob, contexto) => JSON.parse(decifrar(chave, blob, contexto).toString())

// Pseudônimo estável do CPF para busca e auditoria, sem guardar o CPF em claro.
const hmacCpf = (chave, cpf) => crypto.createHmac('sha256', chave).update(cpf).digest('hex')

const sha256 = dados => crypto.createHash('sha256').update(dados).digest()

function chaveApiValida(apresentada, hashesValidos) {
  if (!apresentada) return false
  const h = sha256(apresentada)
  let ok = false
  for (const valido of hashesValidos) ok = crypto.timingSafeEqual(h, valido) || ok
  return ok
}

module.exports = { cifrar, decifrar, cifrarJson, decifrarJson, hmacCpf, sha256, chaveApiValida }
