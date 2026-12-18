'use strict'
// Adaptadores reais contra servidores falsos que reproduzem a documentação
// oficial (respostas, códigos de erro e paginação).
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const serpro = require('../src/fornecedores/serpro')
const escavador = require('../src/fornecedores/escavador')
const { montar, autorizacaoValida, idOp } = require('./ajuda')
const { carregarFornecedores } = require('../src/fornecedores')
const { criarServico } = require('../src/servico')
const { abrirBanco } = require('../src/banco')

const ouvir = s => new Promise(ok => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${s.address().port}`)))
const fechar = s => new Promise(ok => s.close(ok))
const json = (res, status, corpo, cab = {}) => { res.writeHead(status, { 'content-type': 'application/json', ...cab }); res.end(JSON.stringify(corpo)) }

// Dados de teste publicados na documentação do Trial do Serpro.
function serproFalso() {
  const estado = { tokens: 0, consultas: 0, tokenValido: null }
  const s = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/token') {
      let corpo = ''
      req.on('data', c => { corpo += c })
      return req.on('end', () => {
        const ok = req.headers.authorization === 'Basic ' + Buffer.from('chave:segredo').toString('base64') && corpo === 'grant_type=client_credentials'
        if (!ok) return json(res, 401, {})
        estado.tokens++
        estado.tokenValido = `tok${estado.tokens}`
        json(res, 200, { scope: 'am_application_scope default', token_type: 'Bearer', expires_in: 3295, access_token: estado.tokenValido })
      })
    }
    const m = req.url.match(/^\/consulta-cpf-df\/v3\/cpf\/(\d{11})\/(\d{8})$/)
    if (!m) return json(res, 403, {})
    if (req.headers.authorization !== `Bearer ${estado.tokenValido}`) return json(res, 401, {})
    estado.consultas++
    const [, ni, nasc] = m
    const base = { 40442820135: ['14111970', 'Regular'], 40532176871: ['22031982', 'Suspensa'], 88373571094: ['02022000', 'Regular'] }
    if (ni === '30272095079') return json(res, 422, {})
    if (!base[ni]) return json(res, 404, { erro: 'CPF_INEXISTENTE', erroDescricao: 'Ni CPF inexistente' })
    if (base[ni][0] !== nasc) return json(res, 404, { erro: 'DATA_NASCIMENTO_DIVERGENTE', erroDescricao: 'Data de nascimento informada está divergente da constante na base de dados da RFB' })
    json(res, ni === '88373571094' ? 206 : 200, { ni, nome: `Nome do CPF ${ni}`, situacao: { codigo: '0', descricao: base[ni][1] }, nascimento: nasc })
  })
  return { s, estado }
}

test('Serpro: OAuth, conversão de datas, erros documentados e renovação de token', async () => {
  const f = serproFalso()
  const url = await ouvir(f.s)
  try {
    const a = serpro.criar({ env: { SERPRO_URL: url, SERPRO_CONSUMER_KEY: 'chave', SERPRO_CONSUMER_SECRET: 'segredo' } })
    const r = await a.consultar({ cpf: '40442820135', nascimento: '1970-11-14' })
    assert.deepEqual(r.dados, { nome: 'Nome do CPF 40442820135', nascimento: '1970-11-14', situacao: 'Regular' })

    assert.equal((await a.consultar({ cpf: '40532176871', nascimento: '1982-03-22' })).dados.situacao, 'Suspensa')
    assert.equal((await a.consultar({ cpf: '88373571094', nascimento: '2000-02-02' })).dados.parcial, true)
    await assert.rejects(a.consultar({ cpf: '40442820135', nascimento: '1970-11-15' }), e => e.codigo === 'nascimento_divergente')
    await assert.rejects(a.consultar({ cpf: '11144477735', nascimento: '1970-11-14' }), e => e.codigo === 'cpf_inexistente')
    await assert.rejects(a.consultar({ cpf: '30272095079', nascimento: '2009-02-03' }), e => e.codigo === 'titular_menor_de_idade')

    const antes = f.estado.consultas
    await assert.rejects(a.consultar({ cpf: '40442820135' }), e => e.codigo === 'nascimento_obrigatorio')
    assert.equal(f.estado.consultas, antes, 'sem nascimento não pode gastar consulta')
    assert.equal(f.estado.tokens, 1, 'token reaproveitado entre consultas')

    f.estado.tokenValido = 'outro' // token expirou do lado do Serpro
    await a.consultar({ cpf: '40442820135', nascimento: '1970-11-14' })
    assert.equal(f.estado.tokens, 2)

    assert.throws(() => serpro.criar({ env: {} }), /SERPRO_CONSUMER_KEY/)
    const errado = serpro.criar({ env: { SERPRO_URL: url, SERPRO_CONSUMER_KEY: 'x', SERPRO_CONSUMER_SECRET: 'y' } })
    await assert.rejects(errado.consultar({ cpf: '40442820135', nascimento: '1970-11-14' }), e => e.codigo === 'credencial_recusada')
  } finally { await fechar(f.s) }
})

// Formato da documentação do Escavador v2: items, links.next, paginator; polo em fontes[].envolvidos[].
function escavadorFalso({ outraOrigem = false } = {}) {
  const estado = { chamadas: [] }
  let base
  const s = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    estado.chamadas.push({ caminho: u.pathname, cpf: u.searchParams.get('cpf_cnpj'), cursor: u.searchParams.get('cursor'), auth: req.headers.authorization })
    if (req.headers.authorization !== 'Bearer tk') return json(res, 401, { error: 'Unauthenticated' })
    const cpf = u.searchParams.get('cpf_cnpj')
    if (cpf === '00000000191') return json(res, 404, { error: 'NotFound' }, { 'creditos-utilizados': '0' })
    if (cpf === '11144477735') return json(res, 402, { error: 'Você não possui saldo em crédito da API.' })
    const cab = { 'creditos-utilizados': '50' }
    if (!u.searchParams.get('cursor')) {
      return json(res, 200, {
        envolvido_encontrado: { nome: 'Maria Almeida Sampaio', quantidade_processos: 2 },
        items: [{
          numero_cnj: '0205615-29.2023.3.12.0026', titulo_polo_ativo: 'Maria Almeida Sampaio', titulo_polo_passivo: 'Engenharia e Construcoes Ltda',
          fontes: [{ status_predito: 'ATIVO', capa: { classe: 'Procedimento Comum Cível' }, envolvidos: [
            { nome: 'Maria Almeida Sampaio', cpf: '52998224725', polo: 'ATIVO', tipo_normalizado: 'Autor' },
            { nome: 'Engenharia e Construcoes Ltda', polo: 'PASSIVO', tipo_normalizado: 'Réu' },
          ] }],
        }],
        links: { next: `${outraOrigem ? 'http://evil.example' : base}/api/v2/envolvido/processos?cpf_cnpj=${cpf}&cursor=abc` },
        paginator: { per_page: 100 },
      }, cab)
    }
    json(res, 200, {
      items: [{ numero_cnj: '0000123-45.2022.8.26.0100', fontes: [{ status_predito: 'INATIVO', envolvidos: [
        { nome: 'MARIA ALMEIDA SAMPAIO', polo: 'PASSIVO', tipo_normalizado: 'Executado' },
      ] }] }],
      links: { next: null }, paginator: { per_page: 100 },
    }, cab)
  })
  return { s, estado, definirBase: b => { base = b } }
}

test('Escavador: paginação por cursor, polo do titular, identificação por CPF ou nome e custo', async () => {
  const f = escavadorFalso()
  const url = await ouvir(f.s); f.definirBase(url)
  try {
    const a = escavador.criar({ env: { ESCAVADOR_URL: url, ESCAVADOR_TOKEN: 'tk' } })
    const r = await a.consultar({ cpf: '52998224725', nome: 'Maria Almeida Sampaio' })
    assert.equal(r.custoCentavos, 100)
    assert.equal(r.dados.completo, true)
    assert.deepEqual(r.dados.processos, [
      { numeroCnj: '0205615-29.2023.3.12.0026', polo: 'Autor', classe: 'Procedimento Comum Cível', situacao: 'Ativo (previsto pela fonte)', parteNome: 'Maria Almeida Sampaio', identificadoPor: 'cpf' },
      { numeroCnj: '0000123-45.2022.8.26.0100', polo: 'Réu', situacao: 'Inativo (previsto pela fonte)', parteNome: 'MARIA ALMEIDA SAMPAIO', identificadoPor: 'nome' },
    ])
    assert.equal(f.estado.chamadas[0].caminho, '/api/v2/envolvido/processos')
    assert.equal(f.estado.chamadas[0].cpf, '52998224725')
    assert.equal(f.estado.chamadas[1].cursor, 'abc')

    const umaPagina = escavador.criar({ env: { ESCAVADOR_URL: url, ESCAVADOR_TOKEN: 'tk', ESCAVADOR_MAX_PAGINAS: '1' } })
    assert.equal((await umaPagina.consultar({ cpf: '52998224725', nome: 'X' })).dados.completo, false)

    assert.deepEqual((await a.consultar({ cpf: '00000000191', nome: 'X' })).dados, { completo: true, processos: [] })
    await assert.rejects(a.consultar({ cpf: '11144477735', nome: 'X' }), e => e.codigo === 'sem_saldo')
    await assert.rejects(escavador.criar({ env: { ESCAVADOR_URL: url, ESCAVADOR_TOKEN: 'errado' } }).consultar({ cpf: '52998224725' }), e => e.codigo === 'credencial_recusada')
  } finally { await fechar(f.s) }
})

test('Escavador: não envia o token para outro servidor indicado em links.next', async () => {
  const f = escavadorFalso({ outraOrigem: true })
  const url = await ouvir(f.s); f.definirBase(url)
  try {
    const a = escavador.criar({ env: { ESCAVADOR_URL: url, ESCAVADOR_TOKEN: 'tk' } })
    await assert.rejects(a.consultar({ cpf: '52998224725', nome: 'X' }), e => e.codigo === 'resposta_invalida')
    assert.equal(f.estado.chamadas.length, 1)
  } finally { await fechar(f.s) }
})

test('serviço com Serpro e Escavador: homônimo por nome vai para revisão e custo entra nas métricas', async () => {
  const fs = serproFalso(), fe = escavadorFalso()
  const us = await ouvir(fs.s), ue = await ouvir(fe.s); fe.definirBase(ue)
  try {
    const { config } = montar({ env: {
      MODO: 'producao', FONTE_CADASTRO: 'serpro', SERPRO_URL: us, SERPRO_CONSUMER_KEY: 'chave', SERPRO_CONSUMER_SECRET: 'segredo',
      FONTE_JUDICIAL: 'escavador', ESCAVADOR_URL: ue, ESCAVADOR_TOKEN: 'tk',
    }, fornecedores: {} })
    const servico = criarServico({ db: abrirBanco(':memory:'), config, fornecedores: carregarFornecedores(config) })
    // CPF do Trial do Serpro com dígitos válidos não é o mesmo do Escavador falso;
    // aqui interessa o cadastro "inexistente" virar falha isolada e o judicial seguir.
    const aut = servico.registrarAutorizacao('ana', autorizacaoValida({ nome: 'Maria Almeida Sampaio', escopos: ['cadastro', 'judicial'] }))
    const a = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro', 'judicial'], idOperacao: idOp() })
    assert.equal(a.demonstracao, false)
    assert.equal(a.fontes.cadastro.situacao, 'falha')
    assert.equal(a.fontes.cadastro.erro, 'cpf_inexistente')
    assert.equal(a.fontes.judicial.situacao, 'ok')
    assert.equal(a.resumo.judicial.reu[0].revisarIdentidade, true)
    assert.equal(a.resumo.judicial.autor[0].revisarIdentidade, false)
    assert.ok(a.alertas.some(x => x.codigo === 'possivel_homonimo'))
    const m = servico.metricas('admin', {})
    assert.equal(m.chamadasFornecedor.find(c => c.fornecedor === 'escavador').custo_informado_centavos, 100)
    assert.ok(m.chamadasFornecedor.some(c => c.fornecedor === 'serpro' && c.codigo_erro === 'cpf_inexistente'))
  } finally { await fechar(fs.s); await fechar(fe.s) }
})
