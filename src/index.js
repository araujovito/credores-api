'use strict'
const fs = require('node:fs')
const path = require('node:path')

const arquivoEnv = path.join(__dirname, '..', '.env')
if (fs.existsSync(arquivoEnv)) process.loadEnvFile(arquivoEnv)

const { carregarConfig, ErroConfig } = require('./config')
const { abrirBanco } = require('./banco')
const { carregarFornecedores } = require('./fornecedores')
const { criarServico } = require('./servico')
const { criarServidor } = require('./servidor')

function iniciar(env = process.env) {
  const config = carregarConfig(env)
  const db = abrirBanco(config.banco)
  const fornecedores = carregarFornecedores(config)
  const servico = criarServico({ db, config, fornecedores })

  const interrompidas = servico.recuperarInterrompidas()
  if (interrompidas) console.warn(`${interrompidas} análise(s) interrompida(s) na última execução: podem ser repetidas com o mesmo idOperacao.`)
  servico.expurgar()
  const expurgoHorario = setInterval(() => {
    try { servico.expurgar() } catch (e) { console.error('Falha no expurgo:', e.name) }
  }, 3_600_000)
  expurgoHorario.unref()

  const servidor = criarServidor({ servico, config })
  servidor.listen(config.porta, config.host, () => {
    const { address, port } = servidor.address()
    console.info(`credores ouvindo em http://${address}:${port} (modo ${config.modo})`)
    console.info('fontes:', JSON.stringify(servico.situacaoFontes()))
  })

  const encerrar = () => {
    clearInterval(expurgoHorario)
    servidor.close(() => { db.close(); process.exit(0) })
    setTimeout(() => process.exit(1), 10_000).unref()
  }
  process.once('SIGTERM', encerrar)
  process.once('SIGINT', encerrar)
  return { servidor, db, servico, config }
}

if (require.main === module) {
  try { iniciar() } catch (e) {
    if (e instanceof ErroConfig || /FONTE_|HTTPS|URL|DATAJUD/.test(e.message)) { console.error('Configuração inválida:', e.message); process.exit(2) }
    throw e
  }
}

module.exports = { iniciar }
