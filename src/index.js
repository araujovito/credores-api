'use strict'
// node:sqlite e process.loadEnvFile exigem Node 22.13+: falhar com mensagem clara, não no meio da partida.
const [maior, menor] = process.versions.node.split('.').map(Number)
if (maior < 22 || (maior === 22 && menor < 13)) {
  console.error(`Configuração inválida: este serviço exige Node 22.13 ou mais novo (em uso: ${process.versions.node}, em ${process.execPath}).`)
  process.exit(2)
}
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
  const retomadas = servico.retomarAndamentos()
  if (retomadas) console.info(`${retomadas} análise(s) com andamentos que falharam: nova tentativa agendada.`)
  const expurgoHorario = setInterval(() => {
    try { servico.expurgar() } catch (e) { console.error('Falha no expurgo:', e.name) }
  }, 3_600_000)
  expurgoHorario.unref()

  // Monitoramento automático: a cada hora verifica um lote dos processos que
  // passaram do intervalo (MONITORAMENTO_INTERVALO_HORAS). Exige DATAJUD=ativado.
  if ((config.publicacoes.ativo || config.identidadeDjen) && env.DATAJUD !== 'ativado') throw new ErroConfig('PUBLICACOES_DJEN e IDENTIDADE_DJEN exigem DATAJUD=ativado (rodam junto com a busca de andamentos)')
  let monitoramentoHorario = null
  if (config.monitoramento.automatico) {
    if (env.DATAJUD !== 'ativado') throw new ErroConfig('MONITORAMENTO=ativado exige DATAJUD=ativado')
    const ciclo = () => servico.verificarMonitoramento('sistema')
      .catch(e => { if (e?.codigo !== 'verificacao_em_andamento') console.error('Falha no monitoramento:', e?.codigo || e?.name) })
    monitoramentoHorario = setInterval(ciclo, 3_600_000)
    monitoramentoHorario.unref()
    setTimeout(ciclo, 60_000).unref()
  }

  if (!['127.0.0.1', '::1', 'localhost'].includes(config.host)) {
    console.warn(`AVISO: ouvindo em ${config.host} sem TLS. Fora da própria máquina, a chave de API e os dados trafegam em claro: use um proxy com HTTPS na frente.`)
  }
  const servidor = criarServidor({ servico, config })
  servidor.listen(config.porta, config.host, () => {
    const { address, port } = servidor.address()
    console.info(`credores ouvindo em http://${address}:${port} (modo ${config.modo})`)
    console.info('fontes:', JSON.stringify(servico.situacaoFontes()))
  })

  const encerrar = () => {
    clearInterval(expurgoHorario)
    if (monitoramentoHorario) clearInterval(monitoramentoHorario)
    servico.encerrar()
    servidor.close(() => { db.close(); process.exit(0) })
    setTimeout(() => process.exit(1), 10_000).unref()
  }
  process.once('SIGTERM', encerrar)
  process.once('SIGINT', encerrar)
  return { servidor, db, servico, config }
}

if (require.main === module) {
  try { iniciar() } catch (e) {
    if (e instanceof ErroConfig || /FONTE_|HTTPS|URL|DATAJUD|DJEN|PROCESSOS_RJ|INFOSIMPLES|Resolução/.test(e.message)) { console.error('Configuração inválida:', e.message); process.exit(2) }
    throw e
  }
}

module.exports = { iniciar }
