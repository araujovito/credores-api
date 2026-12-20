'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { montar, autorizacaoValida, idOp, CHAVE_API } = require('./ajuda')
const { criarServidor } = require('../src/servidor')
const { carregarFornecedores } = require('../src/fornecedores')
const { pdfSimples } = require('../src/fornecedores/simulado')

const ouvir = s => new Promise(ok => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${s.address().port}`)))
const fechar = s => new Promise(ok => s.close(ok))

// Fornecedor externo falso que responde no formato do adaptador http-padrao.
function fornecedorFalso() {
  const recebidas = []
  const s = http.createServer((req, res) => {
    let corpo = ''
    req.on('data', c => { corpo += c })
    req.on('end', () => {
      recebidas.push({ chave: req.headers['idempotency-key'], auth: req.headers.authorization, corpo: JSON.parse(corpo) })
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        dados: { resultado: 'nada_consta', abrangencia: 'Justiça Federal', emitidaEm: '2026-12-18', codigoValidacao: 'ABC123' },
        documentos: [{ tipo: 'application/pdf', nome: 'certidao.pdf', base64: pdfSimples(['Certidao do fornecedor']).toString('base64') }],
      }))
    })
  })
  return { s, recebidas }
}

test('API: autenticação, operador, fluxo completo pela rede e download de documentos', async () => {
  const falso = fornecedorFalso()
  const urlFalso = await ouvir(falso.s)
  const { config, servico } = montar({ env: { FONTE_CRIMINAL: 'http-padrao', FONTE_CRIMINAL_URL: urlFalso, FONTE_CRIMINAL_TOKEN: 'segredo-fornecedor' } })
  const fornecedores = carregarFornecedores(config)
  const servicoReal = require('../src/servico').criarServico({ db: require('../src/banco').abrirBanco(':memory:'), config, fornecedores })
  const servidor = criarServidor({ servico: servicoReal, config, log: {} })
  const base = await ouvir(servidor)
  const chamar = (metodo, caminho, corpo, cab = {}) => fetch(base + caminho, {
    method: metodo,
    headers: { authorization: `Bearer ${CHAVE_API}`, 'x-operador': 'ana@sistema', ...(corpo ? { 'content-type': 'application/json' } : {}), ...cab },
    body: corpo ? JSON.stringify(corpo) : undefined,
  })
  try {
    assert.equal((await fetch(base + '/saude')).status, 200)
    assert.equal((await chamar('GET', '/v1/fontes', null, { authorization: 'Bearer errada' })).status, 401)
    assert.equal((await chamar('GET', '/v1/fontes', null, { 'x-operador': '' })).status, 400)
    assert.equal((await chamar('GET', '/v1/inexistente')).status, 404)
    assert.equal((await chamar('DELETE', '/v1/fontes')).status, 405)
    assert.equal((await fetch(base + '/v1/autorizacoes', { method: 'POST', headers: { authorization: `Bearer ${CHAVE_API}`, 'x-operador': 'ana', 'content-type': 'text/plain' }, body: '{}' })).status, 415)

    const fontes = await (await chamar('GET', '/v1/fontes')).json()
    assert.equal(fontes.fontes.criminal, `http-padrao:${new URL(urlFalso).host}`)

    const r1 = await chamar('POST', '/v1/autorizacoes', autorizacaoValida())
    assert.equal(r1.status, 201)
    assert.equal(r1.headers.get('cache-control'), 'no-store')
    const aut = await r1.json()

    const idOperacao = idOp()
    const r2 = await chamar('POST', '/v1/analises', { autorizacaoId: aut.id, fontes: ['cadastro', 'criminal'], idOperacao })
    assert.equal(r2.status, 201)
    const analise = await r2.json()
    assert.equal(analise.fontes.criminal.situacao, 'ok')
    assert.equal(analise.fontes.criminal.dados.codigoValidacao, 'ABC123')
    assert.equal(falso.recebidas[0].chave, `${idOperacao}:criminal`)
    assert.equal(falso.recebidas[0].auth, 'Bearer segredo-fornecedor')
    assert.equal(falso.recebidas[0].corpo.cpf, '52998224725')

    const repetida = await chamar('POST', '/v1/analises', { autorizacaoId: aut.id, fontes: ['cadastro', 'criminal'], idOperacao })
    assert.equal(repetida.status, 200)
    assert.equal(falso.recebidas.length, 1)

    const doc = analise.fontes.criminal.documentos[0]
    const r3 = await chamar('GET', `/v1/analises/${analise.id}/documentos/${doc.id}`)
    assert.equal(r3.status, 200)
    assert.equal(r3.headers.get('content-type'), 'application/pdf')
    assert.equal(r3.headers.get('x-conteudo-sha256'), doc.sha256)
    assert.match(r3.headers.get('content-disposition'), /attachment; filename="certidao.pdf"/)
    assert.equal(Buffer.from(await r3.arrayBuffer()).subarray(0, 5).toString(), '%PDF-')

    const termo = await chamar('GET', `/v1/autorizacoes/${aut.id}/termo`)
    assert.equal(termo.headers.get('x-conteudo-sha256'), aut.termo.sha256)
    assert.match(termo.headers.get("content-disposition"), /termo-.*\.pdf"/)

    const lista = await (await chamar('GET', `/v1/analises?autorizacaoId=${aut.id}`)).json()
    assert.equal(lista.analises.length, 1)
    assert.equal(lista.analises[0].fontes, undefined)

    const rev = await chamar('POST', `/v1/analises/${analise.id}/revisao`, { decisao: 'conferida', nota: 'ok' })
    assert.equal(rev.status, 403)
    const rev2 = await chamar('POST', `/v1/analises/${analise.id}/revisao`, { decisao: 'conferida', nota: 'Conferido com a certidão' }, { 'x-operador': 'bruno@sistema' })
    assert.equal((await rev2.json()).revisao.situacao, 'conferida')

    // Decisão de identidade pela rota: validação e regra de quem pode decidir.
    assert.equal((await chamar('POST', `/v1/analises/${analise.id}/identidade`, { decisoes: [] }, { 'x-operador': 'bruno@sistema' })).status, 400)
    const ident = await chamar('POST', `/v1/analises/${analise.id}/identidade`, { nota: 'x', decisoes: [{ numero: '0001234-38.2025.8.19.0001', decisao: 'titular' }] })
    assert.equal(ident.status, 403)
    assert.equal((await ident.json()).erro.codigo, 'revisor_igual_executor')

    const rel = await chamar('GET', `/v1/analises/${analise.id}/relatorio`)
    assert.equal(rel.status, 200)
    assert.match(rel.headers.get('content-type'), /text\/html/)
    assert.match(rel.headers.get('content-security-policy'), /default-src 'none'/)
    const pagina = await rel.text()
    assert.ok(pagina.includes('Análise de credor') && pagina.includes('Conferido com a certidão') && !pagina.includes('<script'))
    assert.equal((await chamar('GET', '/v1/analises/00000000-0000-4000-8000-000000000000/relatorio')).status, 404)

    assert.equal((await chamar('POST', '/v1/titulares/acesso', { cpf: 'abc' })).status, 400)
    const elim = await (await chamar('POST', '/v1/titulares/eliminacao', { cpf: '529.982.247-25' })).json()
    assert.equal(elim.analises, 1)
    assert.equal((await chamar('GET', `/v1/analises/${analise.id}/documentos/${doc.id}`)).status, 404)

    const audit = await (await chamar('GET', '/v1/auditoria')).json()
    const acoes = audit.eventos.map(e => e.acao)
    for (const a of ['autorizacao.registrada', 'analise.executada', 'documento.baixado', 'autorizacao.termo_baixado', 'analise.revisada', 'titular.eliminado']) assert.ok(acoes.includes(a), a)
    assert.ok(!JSON.stringify(audit).includes('52998224725'))
    assert.ok(audit.eventos.some(e => e.operador === 'bruno@sistema'))

    const metricas = await (await chamar('GET', '/v1/metricas')).json()
    assert.ok(metricas.chamadasFornecedor.some(c => c.fonte === 'criminal' && c.situacao === 'ok' && c.quantidade === 1))

    const grande = await chamar('POST', '/v1/analises', { lixo: 'x'.repeat(70 * 1024) })
    assert.equal(grande.status, 413)
    void servico
  } finally {
    await fechar(servidor); await fechar(falso.s)
  }
})

test('adaptador http-padrao exige HTTPS fora de localhost e token', () => {
  const { criar } = require('../src/fornecedores/http-padrao')
  assert.throws(() => criar({ fonte: 'judicial', env: { FONTE_JUDICIAL_URL: 'http://exemplo.com/x', FONTE_JUDICIAL_TOKEN: 't' } }), /HTTPS/)
  assert.throws(() => criar({ fonte: 'judicial', env: { FONTE_JUDICIAL_URL: 'https://exemplo.com/x' } }), /TOKEN/)
  assert.ok(criar({ fonte: 'judicial', env: { FONTE_JUDICIAL_URL: 'https://exemplo.com/x', FONTE_JUDICIAL_TOKEN: 't' } }))
})

test('comando analisar: registra o termo, executa, espera os andamentos e salva o relatório', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
  const { PassThrough } = require('node:stream')
  const { principal } = require('../scripts/analisar')
  const { termoPdf } = require('./ajuda')
  const { config, servico } = montar() // modo demonstração: fontes simuladas
  const servidor = criarServidor({ servico, config, log: {} })
  const base = await ouvir(servidor)
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'credores-cli-'))
  const termo = path.join(pasta, 'termo.pdf')
  fs.writeFileSync(termo, Buffer.from(termoPdf().base64, 'base64'))
  const entrada = new PassThrough(), saida = new PassThrough()
  let tela = ''
  saida.on('data', d => { tela += d })
  // Respostas na ordem das perguntas; linha vazia aceita o padrão.
  for (const linha of [termo, 'Marina Exemplo', '529.982.247-25', '1987-05-14', 'Maria Exemplo', 'RJ', 'Análise de crédito do possível credor', 'cadastro,judicial', '', '', '']) entrada.write(linha + '\n')
  try {
    const r = await principal({ env: { CREDORES_URL: base, CREDORES_CHAVE_API: CHAVE_API, CREDORES_OPERADOR: 'ana', CREDORES_ESPERA_MS: '20' }, entrada, saida, pasta })
    const html = fs.readFileSync(r.arquivo, 'utf8')
    assert.ok(html.includes('Análise de credor') && html.includes('Marina Exemplo'))
    assert.equal(fs.statSync(r.arquivo).mode & 0o777, 0o600)
    assert.match(tela, /Autorização registrada/)
    assert.ok(!tela.includes(CHAVE_API), 'a chave não é ecoada')
    // Erro do serviço aparece com o código.
    const e2 = new PassThrough()
    for (const linha of [termo, 'Marina Exemplo', '111.111.111-11', '', '', '', 'x', 'judicial', '', '', '']) e2.write(linha + '\n')
    await assert.rejects(principal({ env: { CREDORES_URL: base, CREDORES_CHAVE_API: CHAVE_API, CREDORES_OPERADOR: 'ana' }, entrada: e2, saida: new PassThrough(), pasta }), /400 cpf_invalido/)
    // O relatório em claro some quando a análise deixa de existir; arquivo de outro tipo na pasta não é tocado.
    config.pastaRelatorios = pasta
    servico.eliminarTitular('admin', { cpf: '529.982.247-25' })
    assert.ok(!fs.existsSync(r.arquivo), 'eliminação do titular apaga o relatório salvo')
    assert.ok(fs.existsSync(termo))
    // Retomada: com a autorização e o idOperacao de uma execução anterior, nada é perguntado e não nasce outra autorização.
    const aut = servico.registrarAutorizacao('ana', require('./ajuda').autorizacaoValida())
    const idOperacao = 'retomada-0001'
    const env2 = { CREDORES_URL: base, CREDORES_CHAVE_API: CHAVE_API, CREDORES_OPERADOR: 'ana', CREDORES_ESPERA_MS: '20', CREDORES_AUTORIZACAO_ID: aut.id, CREDORES_ID_OPERACAO: idOperacao }
    const fechada = () => { const p = new PassThrough(); p.end(); return p }
    const r1 = await principal({ env: env2, entrada: fechada(), saida: new PassThrough(), pasta })
    const r2 = await principal({ env: env2, entrada: fechada(), saida: new PassThrough(), pasta })
    assert.equal(r1.analiseId, r2.analiseId, 'o mesmo idOperacao devolve a mesma análise')
    // Endereço fora da máquina sem HTTPS, serviço fora do ar e termo que não é arquivo: erro antes de qualquer envio.
    await assert.rejects(principal({ env: { CREDORES_URL: 'http://exemplo.invalid', CREDORES_CHAVE_API: CHAVE_API, CREDORES_OPERADOR: 'ana' }, entrada: fechada(), saida: new PassThrough(), pasta }), /HTTPS/)
    await assert.rejects(principal({ env: { CREDORES_URL: 'http://127.0.0.1:9', CREDORES_CHAVE_API: CHAVE_API, CREDORES_OPERADOR: 'ana' }, entrada: fechada(), saida: new PassThrough(), pasta }), /fora do ar/)
    const e3 = new PassThrough(); e3.end(pasta + '\n')
    await assert.rejects(principal({ env: { CREDORES_URL: base, CREDORES_CHAVE_API: CHAVE_API, CREDORES_OPERADOR: 'ana' }, entrada: e3, saida: new PassThrough(), pasta }), /Termo não encontrado/)
  } finally {
    await servico.aguardarSegundoPlano()
    await fechar(servidor)
    fs.rmSync(pasta, { recursive: true, force: true })
  }
})

test('log de acesso: caminho que não é rota conhecida não é gravado (pode ser um CPF na URL)', async () => {
  const linhas = []
  const { config, servico } = montar()
  const servidor = criarServidor({ servico, config, log: { info: l => linhas.push(l) } })
  const base = await ouvir(servidor)
  try {
    const cab = { authorization: `Bearer ${CHAVE_API}`, 'x-operador': 'ana' }
    await fetch(base + '/v1/titulares/52998224725', { headers: cab })
    await fetch(base + '/v1/fontes', { headers: cab })
    await fetch(base + '/v1/processos/0001234-38.2025.8.19.0001', { headers: cab })
    const tudo = linhas.join('\n')
    assert.ok(!tudo.includes('52998224725') && !tudo.includes('0001234'))
    assert.ok(tudo.includes('(rota inexistente) 404') && tudo.includes('/v1/fontes 200') && tudo.includes('/v1/processos/…'))
  } finally { await fechar(servidor) }
})

test('servidor: alvo de requisição malformado responde 400 e não derruba o processo', async () => {
  const net = require('node:net')
  const { config, servico } = montar()
  const servidor = criarServidor({ servico, config, log: {} })
  const base = new URL(await ouvir(servidor))
  const cru = alvo => new Promise((ok, falhar) => {
    const c = net.connect(Number(base.port), base.hostname, () => c.write(`GET ${alvo} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`))
    let r = ''
    c.on('data', d => { r += d }); c.on('end', () => ok(r)); c.on('error', falhar)
  })
  try {
    for (const alvo of ['//', 'http://[', '//x:99999/']) assert.match(await cru(alvo), /^HTTP\/1\.1 400 /, alvo)
    assert.equal((await fetch(`${base.origin}/saude`)).status, 200, 'o servidor continua de pé')
  } finally { await fechar(servidor) }
})

test('HTTP: erro respondido antes do fim do corpo fecha a conexão; excesso evidente recebe 413 antes do corte', async () => {
  const net = require('node:net')
  const { servico, config } = montar({ fornecedores: {} })
  const servidor = criarServidor({ servico, config })
  const base = await ouvir(servidor)
  const porta = Number(new URL(base).port)
  const cru = (cabecalho, enviar) => new Promise(ok => {
    const s = net.connect(porta, '127.0.0.1')
    let recebido = ''
    const inicio = Date.now()
    s.on('data', d => { recebido += d })
    s.on('error', () => {})
    s.on('close', () => ok({ recebido, ms: Date.now() - inicio }))
    s.write(cabecalho)
    enviar?.(s)
    setTimeout(() => s.destroy(), 3000).unref()
  })
  try {
    // Sem chave, corpo em partes que nunca termina: 401 e a conexão é fechada pelo servidor.
    const semChave = await cru('POST /v1/analises HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n5\r\n{"a":\r\n')
    assert.match(semChave.recebido, /^HTTP\/1\.1 401 /)
    assert.match(semChave.recebido, /connection: close/i)
    assert.ok(semChave.ms < 2000, 'fechou sem esperar o resto do corpo')
    // Com chave, corpo declarado muito acima do limite: a resposta 413 chega antes do corte.
    const grande = await cru(`POST /v1/analises HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${CHAVE_API}\r\nX-Operador: op1\r\nContent-Type: application/json\r\nContent-Length: 50000000\r\n\r\n{"a":"`)
    assert.match(grande.recebido, /^HTTP\/1\.1 413 /)
    assert.ok(grande.ms < 2000)
    assert.equal((await fetch(`${base}/saude`)).status, 200)
  } finally { await fechar(servidor) }
})

test('HTTP: erro em GET sem corpo mantém a conexão para o pedido seguinte', async () => {
  const net = require('node:net')
  const { servico, config } = montar({ fornecedores: {} })
  const servidor = criarServidor({ servico, config, log: {} })
  const base = await ouvir(servidor)
  try {
    const recebido = await new Promise(ok => {
      const s = net.connect(Number(new URL(base).port), '127.0.0.1')
      let tudo = ''
      s.on('data', d => { tudo += d; if ((tudo.match(/HTTP\/1\.1 /g) || []).length === 2) { s.destroy(); ok(tudo) } })
      s.on('error', () => {})
      // Dois pedidos na mesma conexão: o primeiro dá 401 (sem chave), o segundo tem de ser respondido.
      s.write('GET /v1/analises/x HTTP/1.1\r\nHost: x\r\n\r\nGET /saude HTTP/1.1\r\nHost: x\r\n\r\n')
      setTimeout(() => { s.destroy(); ok(tudo) }, 2000).unref()
    })
    assert.match(recebido, /^HTTP\/1\.1 401 /)
    assert.ok(!/connection: close/i.test(recebido.split('\r\n\r\n')[0]))
    assert.match(recebido, /HTTP\/1\.1 200 /)
  } finally { await fechar(servidor) }
})
