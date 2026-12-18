'use strict'
// Gera as chaves do serviço. A chave de API em texto é mostrada uma única vez:
// entregue ao sistema que vai chamar a API. No .env fica só o SHA-256 dela.
const crypto = require('node:crypto')
const b64 = () => crypto.randomBytes(32).toString('base64')
const chaveApi = crypto.randomBytes(32).toString('base64url')
console.log('# --- cole no .env do serviço ---')
console.log(`CHAVE_CIFRA=${b64()}`)
console.log(`CHAVE_HMAC=${b64()}`)
console.log(`CHAVES_API_SHA256=${crypto.createHash('sha256').update(chaveApi).digest('hex')}`)
console.log('\n# --- entregue ao sistema que chama a API (não guarde no .env) ---')
console.log(`CHAVE_API=${chaveApi}`)
console.error('\nAtenção: perder CHAVE_CIFRA torna os dados ilegíveis; trocar CHAVE_HMAC impede achar registros por CPF.')
