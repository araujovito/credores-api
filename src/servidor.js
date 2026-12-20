'use strict'
const { relatorioHtml } = require('./relatorio')
const http = require('node:http')
const crypto = require('node:crypto')
const { chaveApiValida } = require('./cripto')
const { ErroServico } = require('./servico')

const LIMITE_JSON = 64 * 1024
const OPERADOR = /^[\w.@:+-]{1,100}$/

// [método, padrão, nome da operação no serviço, preparo dos argumentos]
const ROTAS = [
  ['GET', '/v1/fontes', (s) => ({ fontes: s.situacaoFontes() })],
  ['POST', '/v1/autorizacoes', (s, r) => s.registrarAutorizacao(r.operador, r.corpo), 201],
  ['GET', '/v1/autorizacoes/:id', (s, r) => s.obterAutorizacao(r.operador, r.p.id)],
  ['GET', '/v1/autorizacoes/:id/termo', (s, r) => arquivo(s.obterTermo(r.operador, r.p.id))],
  ['POST', '/v1/autorizacoes/:id/revogacao', (s, r) => s.revogarAutorizacao(r.operador, r.p.id, r.corpo)],
  ['POST', '/v1/analises', async (s, r) => {
    const a = await s.executarAnalise(r.operador, r.corpo)
    return a.reaproveitada ? a : { status: 201, corpo: a }
  }],
  ['GET', '/v1/analises', (s, r) => ({ analises: s.listarAnalises(r.operador, r.q) })],
  ['GET', '/v1/analises/:id', (s, r) => s.obterAnalise(r.operador, r.p.id)],
  ['GET', '/v1/analises/:id/relatorio', (s, r) => ({ html: relatorioHtml(s.obterAnalise(r.operador, r.p.id)) })],
  ['GET', '/v1/analises/:id/documentos/:doc', (s, r) => arquivo(s.obterDocumento(r.operador, r.p.id, r.p.doc))],
  ['POST', '/v1/analises/:id/andamentos', (s, r) => s.atualizarAndamentos(r.operador, r.p.id)],
  ['POST', '/v1/analises/:id/revisao', (s, r) => s.revisarAnalise(r.operador, r.p.id, r.corpo)],
  ['POST', '/v1/analises/:id/identidade', (s, r) => s.decidirIdentidade(r.operador, r.p.id, r.corpo)],
  ['POST', '/v1/titulares/acesso', (s, r) => s.dadosDoTitular(r.operador, r.corpo)],
  ['POST', '/v1/titulares/eliminacao', (s, r) => s.eliminarTitular(r.operador, r.corpo)],
  ['POST', '/v1/manutencao/expurgo', (s, r) => s.expurgar(r.operador)],
  ['GET', '/v1/processos/:numero', (s, r) => s.consultarProcesso(r.operador, r.p.numero)],
  ['POST', '/v1/autorizacoes/:id/monitoramento', (s, r) => s.incluirMonitoramento(r.operador, r.p.id, r.corpo), 201],
  ['GET', '/v1/monitoramento', (s, r) => ({ monitorados: s.listarMonitoramento(r.operador, r.q) })],
  ['POST', '/v1/monitoramento/verificacao', (s, r) => s.verificarMonitoramento(r.operador, r.corpo)],
  ['GET', '/v1/monitoramento/:id', (s, r) => s.obterMonitorado(r.operador, r.p.id)],
  ['POST', '/v1/monitoramento/:id/encerramento', (s, r) => s.encerrarMonitorado(r.operador, r.p.id)],
  ['GET', '/v1/metricas', (s, r) => s.metricas(r.operador, r.q)],
  ['GET', '/v1/auditoria', (s, r) => ({ eventos: s.listarAuditoria(r.operador, r.q) })],
].map(([metodo, padrao, fn, status = 200]) => ({
  metodo, fn, status,
  literal: !padrao.includes(':'),
  regex: new RegExp('^' + padrao.replace(/:(\w+)/g, '(?<$1>[A-Za-z0-9.-]{1,64})') + '$'),
}))

const arquivo = doc => ({ arquivo: doc })

function responderJson(res, status, corpo) {
  const dados = JSON.stringify(corpo)
  // Erro respondido antes de o corpo do pedido terminar (sem chave, corpo grande): a conexão é fechada
  // depois da resposta, em vez de ficar aberta recebendo o resto.
  // Só quando o pedido tem corpo ainda não lido: GET com erro mantém a conexão (keep-alive e pedidos em sequência).
  const temCorpo = res.req && (res.req.headers['transfer-encoding'] !== undefined || Number(res.req.headers['content-length']) > 0)
  const fechar = status >= 400 && temCorpo && !res.req.complete
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(dados), ...(fechar ? { connection: 'close' } : {}) })
  res.end(dados, fechar ? () => res.req.destroy() : undefined)
}

function lerCorpo(req, limite) {
  return new Promise((ok, falhar) => {
    const tipo = (req.headers['content-type'] || '').split(';')[0].trim()
    // POST sem corpo (ex.: encerramento, expurgo) não precisa declarar tipo.
    const semCorpo = !req.headers['transfer-encoding'] && !(Number(req.headers['content-length']) > 0)
    if (semCorpo && !tipo) return ok({})
    if (tipo !== 'application/json') return falhar(new ErroServico(415, 'tipo_nao_suportado', 'Envie Content-Type: application/json.'))
    const grande = () => new ErroServico(413, 'corpo_grande', 'Corpo da requisição acima do limite.')
    if (Number(req.headers['content-length']) > limite * 4) return falhar(grande())
    const partes = []
    let tamanho = 0
    req.on('data', parte => {
      tamanho += parte.length
      if (tamanho <= limite) partes.push(parte)
      else if (tamanho > limite * 4) { req.pause(); falhar(grande()) } // descarta o excesso; corta só abuso evidente
    })
    req.on('end', () => {
      if (tamanho > limite) return falhar(grande())
      if (!tamanho) return ok({})
      try { ok(JSON.parse(Buffer.concat(partes).toString('utf8'))) } catch { falhar(new ErroServico(400, 'json_invalido', 'JSON inválido.')) }
    })
    req.on('error', falhar)
  })
}

function criarServidor({ servico, config, log = console }) {
  const limiteAutorizacao = Math.ceil(config.limiteDocumentoBytes * 4 / 3) + LIMITE_JSON

  const tratar = async (req, res) => {
    const inicio = Date.now()
    const idRequisicao = crypto.randomUUID()
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('x-requisicao', idRequisicao)
    // Alvo malformado ("GET //") faz o construtor lançar: responde 400 em vez de derrubar o processo.
    let url
    try { url = new URL(req.url, 'http://local') } catch { return responderJson(res, 400, { erro: { codigo: 'url_invalida', mensagem: 'Endereço da requisição inválido.' } }) }
    let operador = '-'
    // Número de processo na URL não vai para o log (ligado a um titular, é dado pessoal).
    // Caminho que não é rota conhecida também não vai inteiro: pode ser um CPF digitado na URL por engano.
    const caminhoLog = url.pathname === '/saude' || ROTAS.some(r => r.regex.test(url.pathname)) ? url.pathname.replace(/^(\/v1\/processos\/).+/, '$1…') : '(rota inexistente)'
    res.on('finish', () => log.info?.(`${new Date().toISOString()} ${req.method} ${caminhoLog} ${res.statusCode} ${Date.now() - inicio}ms operador=${operador} req=${idRequisicao}`))

    try {
      if (req.method === 'GET' && url.pathname === '/saude') return responderJson(res, 200, { ok: true })

      const autorizacao = req.headers.authorization || ''
      const chave = autorizacao.startsWith('Bearer ') ? autorizacao.slice(7) : ''
      if (!chaveApiValida(chave, config.chavesApi)) {
        res.setHeader('www-authenticate', 'Bearer')
        throw new ErroServico(401, 'nao_autenticado', 'Chave de API ausente ou inválida.')
      }
      operador = req.headers['x-operador'] || ''
      // "sistema" é o operador das rotinas automáticas na auditoria: não pode ser declarado de fora.
      if (!OPERADOR.test(operador) || operador.toLowerCase() === 'sistema') {
        operador = '-'
        throw new ErroServico(400, 'operador_obrigatorio', 'Informe X-Operador com o identificador do usuário no sistema de origem.')
      }

      // Caminho literal (ex.: /v1/monitoramento/verificacao) tem preferência sobre o parametrizado (/:id).
      const casam = ROTAS.filter(r => r.regex.test(url.pathname))
      const candidatas = casam.some(r => r.literal) ? casam.filter(r => r.literal) : casam
      if (!candidatas.length) throw new ErroServico(404, 'rota_inexistente', 'Rota inexistente.')
      const rota = candidatas.find(r => r.metodo === req.method)
      if (!rota) { res.setHeader('allow', candidatas.map(r => r.metodo).join(', ')); throw new ErroServico(405, 'metodo_nao_permitido', 'Método não permitido.') }

      const corpo = req.method === 'POST'
        ? await lerCorpo(req, url.pathname === '/v1/autorizacoes' ? limiteAutorizacao : LIMITE_JSON)
        : {}
      if (corpo === null || typeof corpo !== 'object' || Array.isArray(corpo)) throw new ErroServico(400, 'json_invalido', 'O corpo deve ser um objeto JSON.')
      const q = Object.fromEntries(url.searchParams)
      const p = { ...rota.regex.exec(url.pathname).groups }

      const r = await rota.fn(servico, { operador, corpo, q, p })
      if (r && typeof r.html === 'string') {
        // Página sem script e sem recurso externo; o texto de terceiros já vem escapado.
        const dados = Buffer.from(r.html)
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8', 'content-length': dados.length, 'cache-control': 'no-store',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
        })
        return res.end(dados)
      }
      if (r && r.arquivo) {
        const { tipo, nome, sha256, conteudo } = r.arquivo
        const nomeSeguro = nome.replace(/[^\w.-]/g, '_').slice(0, 120)
        res.writeHead(200, {
          'content-type': tipo,
          'content-length': conteudo.length,
          'content-disposition': `attachment; filename="${nomeSeguro}"`,
          'x-conteudo-sha256': sha256,
        })
        return res.end(conteudo)
      }
      if (r && r.status && r.corpo) return responderJson(res, r.status, r.corpo)
      return responderJson(res, rota.status, r)
    } catch (e) {
      if (e instanceof ErroServico) return responderJson(res, e.status, { erro: { codigo: e.codigo, mensagem: e.message } })
      // Não registra corpo nem mensagem de terceiros: podem conter dado pessoal.
      log.error?.(`${new Date().toISOString()} erro interno req=${idRequisicao} ${e?.name}: ${e?.code || ''}\n${e?.stack?.split('\n').slice(1, 6).join('\n')}`)
      if (!res.headersSent) responderJson(res, 500, { erro: { codigo: 'erro_interno', mensagem: `Erro interno. Referência: ${idRequisicao}` } })
      else res.destroy()
    }
  }
  // Rede de segurança: nada que escape do tratamento acima pode virar rejeição
  // sem dono (o Node encerraria o processo, e uma requisição sem chave bastaria).
  return http.createServer((req, res) => {
    tratar(req, res).catch(e => {
      log.error?.(`${new Date().toISOString()} erro fora do tratamento ${e?.name}`)
      try { if (!res.headersSent) responderJson(res, 500, { erro: { codigo: 'erro_interno', mensagem: 'Erro interno.' } }); else res.destroy() } catch { /* conexão já fechada */ }
    })
  })
}

module.exports = { criarServidor }
