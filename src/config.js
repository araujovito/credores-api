'use strict'
const path = require('node:path')
const fs = require('node:fs')

const FONTES = ['cadastro', 'criminal', 'financeiro', 'judicial', 'dividas']

class ErroConfig extends Error {}

function chave32(env, nome) {
  const valor = env[nome]
  if (!valor) throw new ErroConfig(`Defina ${nome} (gere com: npm run chaves)`)
  const bytes = Buffer.from(valor, 'base64')
  if (bytes.length !== 32) throw new ErroConfig(`${nome} precisa ter 32 bytes em base64`)
  return bytes
}

function avisoDe(env) {
  if (!env.AVISO_URL) return null
  let u
  try { u = new URL(env.AVISO_URL) } catch { throw new ErroConfig('AVISO_URL não é uma URL válida') }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)
  if (u.username || u.password || u.hash) throw new ErroConfig('AVISO_URL não aceita usuário, senha nem fragmento')
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new ErroConfig('AVISO_URL precisa usar HTTPS (HTTP só para a própria máquina)')
  if (!/^\S{32,}$/.test(env.AVISO_SEGREDO || '')) throw new ErroConfig('AVISO_SEGREDO é obrigatório com AVISO_URL (32 caracteres ou mais): assina o aviso')
  return { url: u.href, segredo: env.AVISO_SEGREDO }
}

function inteiro(env, nome, padrao, min, max) {
  if (env[nome] === undefined || env[nome] === '') return padrao
  const n = Number(env[nome])
  if (!Number.isInteger(n) || n < min || n > max) throw new ErroConfig(`${nome} deve ser inteiro entre ${min} e ${max}`)
  return n
}

// Fonte = 'desativada' | 'simulado' | nome de um módulo em src/fornecedores.
// Em produção o padrão é 'desativada': fonte sem integração aprovada aparece
// como "sem integração" no resultado, nunca com dado inventado.
function fontesConfiguradas(env, modo) {
  const fontes = {}
  for (const fonte of FONTES) {
    const valor = env[`FONTE_${fonte.toUpperCase()}`] || (modo === 'demonstracao' ? 'simulado' : 'desativada')
    if (valor === 'simulado' && modo !== 'demonstracao') {
      throw new ErroConfig(`FONTE_${fonte.toUpperCase()}=simulado só é aceito com MODO=demonstracao`)
    }
    if (!['desativada', 'simulado'].includes(valor)) {
      if (!/^[a-z0-9-]+$/.test(valor) || !fs.existsSync(path.join(__dirname, 'fornecedores', `${valor}.js`))) {
        throw new ErroConfig(`FONTE_${fonte.toUpperCase()}: módulo src/fornecedores/${valor}.js não encontrado`)
      }
    }
    fontes[fonte] = valor
  }
  return fontes
}

// A chave de API não fica em texto no ambiente: guardamos o SHA-256 dela
// (CHAVES_API_SHA256, separadas por vírgula, para permitir rotação sem parada).
function chavesApi(env) {
  const lista = (env.CHAVES_API_SHA256 || '').split(',').map(s => s.trim()).filter(Boolean)
  if (!lista.length) throw new ErroConfig('Defina CHAVES_API_SHA256 (gere com: npm run chaves)')
  for (const h of lista) if (!/^[0-9a-f]{64}$/.test(h)) throw new ErroConfig('CHAVES_API_SHA256 deve conter hashes SHA-256 em hexadecimal')
  return lista.map(h => Buffer.from(h, 'hex'))
}

function carregarConfig(env = process.env) {
  const modo = env.MODO || 'producao'
  if (!['producao', 'demonstracao'].includes(modo)) throw new ErroConfig('MODO deve ser producao ou demonstracao')
  if (!['ativado', 'desativado', undefined, ''].includes(env.MONITORAMENTO)) throw new ErroConfig('MONITORAMENTO deve ser ativado ou desativado')
  if (!['ativado', 'desativado', undefined, ''].includes(env.IDENTIDADE_DJEN)) throw new ErroConfig('IDENTIDADE_DJEN deve ser ativado ou desativado')
  if (!['ativado', 'desativado', undefined, ''].includes(env.PUBLICACOES_DJEN)) throw new ErroConfig('PUBLICACOES_DJEN deve ser ativado ou desativado')
  return {
    modo,
    host: env.HOST || '127.0.0.1',
    porta: inteiro(env, 'PORTA', 8080, 0, 65535),
    // Caminho relativo vale a partir da raiz do projeto, não de onde o comando foi chamado.
    banco: env.BANCO === ':memory:' ? ':memory:' : path.resolve(path.join(__dirname, '..'), env.BANCO || 'dados/credores.db'),
    // Onde `npm run analisar` salva relatórios em claro; o serviço apaga os de análises que já não existem.
    pastaRelatorios: env.RELATORIOS_DIR ? path.resolve(path.join(__dirname, '..'), env.RELATORIOS_DIR) : env.BANCO === ':memory:' ? null : path.join(path.dirname(path.resolve(path.join(__dirname, '..'), env.BANCO || 'dados/credores.db')), 'relatorios'),
    chaveCifra: chave32(env, 'CHAVE_CIFRA'),
    chaveHmac: chave32(env, 'CHAVE_HMAC'),
    chavesApi: chavesApi(env),
    tempoLimiteMs: inteiro(env, 'TEMPO_LIMITE_MS', 15000, 100, 120000),
    // Fontes lentas (ex.: emissão de certidão) podem ter limite próprio.
    // Módulos que passam pela Infosimples levam de 15 a 40 s: sem limite
    // próprio definido, o padrão deles é 90 s (com 15 s toda consulta estouraria, já cobrada).
    // O mínimo deles é 20 s: a Infosimples não aceita desistir antes de 15 s, e com menos o serviço
    // abandonaria a consulta antes da resposta, que é cobrada do mesmo jeito.
    tempoLimitePorFonte: Object.fromEntries(FONTES.map(f => {
      const pago = /^(infosimples|processos-rj)/.test(env[`FONTE_${f.toUpperCase()}`] || '')
      return [f, inteiro(env, `TEMPO_LIMITE_MS_${f.toUpperCase()}`, pago ? 90000 : inteiro(env, 'TEMPO_LIMITE_MS', 15000, 100, 120000), pago ? 20000 : 100, 600000)]
    })),
    // DataJud responde em 15 a 50 s: limite próprio, folgado.
    tempoLimiteDatajudMs: inteiro(env, 'TEMPO_LIMITE_MS_DATAJUD', 90000, 100, 600000),
    // Monitoramento (DataJud): cada processo é verificado de novo depois de
    // MONITORAMENTO_INTERVALO_HORAS; cada ciclo verifica no máximo MONITORAMENTO_LOTE.
    // Aviso ao sistema de origem quando o monitoramento acha novidade: só identificadores, assinado com HMAC.
    aviso: avisoDe(env),
    monitoramento: {
      automatico: (env.MONITORAMENTO || 'desativado') === 'ativado',
      intervaloHoras: inteiro(env, 'MONITORAMENTO_INTERVALO_HORAS', 168, 1, 720),
      lote: inteiro(env, 'MONITORAMENTO_LOTE', 20, 1, 500),
      maxPorAutorizacao: inteiro(env, 'MONITORAMENTO_MAX_POR_AUTORIZACAO', 100, 1, 1000),
    },
    // Depois da análise, o DataJud completa até este número de processos com
    // situação e último andamento, em segundo plano (0 desliga).
    // Junto com os andamentos, guardar as partes e o texto das últimas intimações
    // publicadas no DJEN de cada processo da análise (desligado por padrão: é mais dado guardado).
    publicacoes: {
      ativo: (env.PUBLICACOES_DJEN || 'desativado') === 'ativado',
      maxPorProcesso: inteiro(env, 'PUBLICACOES_MAX_POR_PROCESSO', 5, 1, 20),
      maxCaracteres: inteiro(env, 'PUBLICACOES_MAX_CARACTERES', 6000, 500, 50000),
    },
    // Conferência de identidade pelo DJEN (CPF no texto, advogado em comum) sem guardar o texto.
    // Com PUBLICACOES_DJEN ligado ela já acontece.
    identidadeDjen: (env.IDENTIDADE_DJEN || 'desativado') === 'ativado',
    andamentosMaxPorAnalise: inteiro(env, 'ANDAMENTOS_MAX_POR_ANALISE', 10, 0, 50),
    // DataJud e diário falham com frequência (429, 504): o que faltou é tentado de novo sozinho, depois de uma espera.
    andamentosRepeticoes: inteiro(env, 'ANDAMENTOS_REPETICOES', 2, 0, 10),
    andamentosRepetirAposMs: inteiro(env, 'ANDAMENTOS_REPETIR_APOS_MS', 180000, 10, 3_600_000),
    maxAnalisesPorAutorizacaoDia: inteiro(env, 'MAX_ANALISES_POR_AUTORIZACAO_DIA', 10, 1, 1000),
    retencaoAnaliseDias: inteiro(env, 'RETENCAO_ANALISE_DIAS', 30, 1, 3650),
    retencaoAutorizacaoDias: inteiro(env, 'RETENCAO_AUTORIZACAO_DIAS', 1825, 0, 7300),
    retencaoAuditoriaDias: inteiro(env, 'RETENCAO_AUDITORIA_DIAS', 1825, 30, 7300),
    limiteDocumentoBytes: inteiro(env, 'LIMITE_DOCUMENTO_BYTES', 5 * 1024 * 1024, 1024, 20 * 1024 * 1024),
    fontes: fontesConfiguradas(env, modo),
    env,
    agora: () => Date.now(),
  }
}

module.exports = { carregarConfig, FONTES, ErroConfig }
