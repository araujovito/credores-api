'use strict'
const crypto = require('node:crypto')
const { carregarConfig } = require('../src/config')
const { abrirBanco } = require('../src/banco')
const { carregarFornecedores } = require('../src/fornecedores')
const { criarServico } = require('../src/servico')
const { pdfSimples } = require('../src/fornecedores/simulado')

const CHAVE_API = 'chave-de-teste'
const CPF = '529.982.247-25'
const CPF_OUTRO = '111.444.777-35'

function montar({ env = {}, banco = ':memory:', fornecedores, datajud, djen } = {}) {
  const config = carregarConfig({
    MODO: 'demonstracao',
    CHAVE_CIFRA: crypto.randomBytes(32).toString('base64'),
    CHAVE_HMAC: crypto.randomBytes(32).toString('base64'),
    CHAVES_API_SHA256: crypto.createHash('sha256').update(CHAVE_API).digest('hex'),
    TEMPO_LIMITE_MS: '300',
    BANCO: banco,
    ...env,
  })
  let deslocamento = 0
  config.agora = () => Date.now() + deslocamento
  const db = abrirBanco(config.banco)
  const servico = criarServico({ db, config, fornecedores: fornecedores ?? carregarFornecedores(config), ...(datajud !== undefined ? { datajud } : {}), ...(djen !== undefined ? { djen } : {}) })
  return { config, db, servico, avancarDias: d => { deslocamento += d * 86_400_000 } }
}

const hoje = (dias = 0) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(Date.now() + dias * 86_400_000)

const termoPdf = () => ({ tipo: 'application/pdf', base64: pdfSimples(['Termo de autorizacao assinado']).toString('base64') })

const autorizacaoValida = (extra = {}) => ({
  cpf: CPF, nome: 'Marina Exemplo', nascimento: '1987-05-14',
  finalidade: 'Análise de crédito do possível credor, com autorização expressa',
  escopos: ['cadastro', 'criminal', 'financeiro', 'judicial'],
  concedidaEm: hoje(), validaAte: hoje(90), termo: termoPdf(), ...extra,
})

let seq = 0
const idOp = () => `op-${process.pid}-${Date.now()}-${++seq}`

module.exports = { montar, autorizacaoValida, termoPdf, idOp, hoje, CHAVE_API, CPF, CPF_OUTRO }
