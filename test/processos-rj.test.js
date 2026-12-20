'use strict'
// Processos no RJ (Infosimples por CPF + DJEN por nome) contra servidores falsos.
// Campos das respostas conforme a documentação da Infosimples (tjrj/trf2
// processo-eproc, trt1/ceat) e o formato real do DJEN conferido em 20/12/2026.
// Nomes e números são fictícios.
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const processosRj = require('../src/fornecedores/processos-rj')
const { criarDjen } = require('../src/djen')
const { validarResposta } = require('../src/fornecedores/contrato')
const { consolidar } = require('../src/consolidar')

const ouvir = s => new Promise(ok => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${s.address().port}`)))
const fechar = s => new Promise(ok => s.close(ok))

function cnj(n, ano, j, tr, origem) {
  const dv = String(98n - (BigInt(n + ano + j + tr + origem + '00') % 97n)).padStart(2, '0')
  return `${n}-${dv}.${ano}.${j}.${tr}.${origem}`
}
const P1 = cnj('5001234', '2025', '8', '19', '0001') // TJRJ eproc, achado pelo CPF e pelo nome
const P2 = cnj('0801111', '2024', '8', '19', '0038') // TJRJ sistema antigo, só no DJEN
const P3 = cnj('0600123', '2024', '6', '19', '0001') // TRE-RJ, só no DJEN
const digitos = n => n.replace(/\D/g, '')

function falso({ infosimples = {}, djen = {} } = {}) {
  const pedidos = []
  const s = http.createServer((req, res) => {
    let corpo = ''
    req.on('data', c => { corpo += c })
    req.on('end', () => {
      const url = new URL(req.url, 'http://x')
      res.setHeader('content-type', 'application/json')
      if (url.pathname.startsWith('/api/v2/consultas/')) {
        const servico = url.pathname.replace('/api/v2/consultas/', '')
        const p = Object.fromEntries(new URLSearchParams(corpo))
        pedidos.push({ servico, p })
        const [code, data] = infosimples[servico]?.(p) ?? [612, []]
        return res.end(JSON.stringify({ code, header: { billable: code === 200 || code === 612, price: code === 200 || code === 612 ? '0.26' : '0.0' }, data, site_receipts: [] }))
      }
      if (url.pathname === '/api/v1/comunicacao') {
        const q = Object.fromEntries(url.searchParams)
        pedidos.push({ servico: 'djen', p: q })
        const r = djen[q.siglaTribunal]?.(q)
        if (r === 429) { res.statusCode = 429; return res.end('{}') }
        const items = Array.isArray(r) ? r : r?.items ?? []
        return res.end(JSON.stringify({ status: 'success', count: r?.count ?? items.length, items }))
      }
      res.statusCode = 404; res.end('{}')
    })
  })
  return { s, pedidos }
}

const publicacao = (numero, tribunal, destinatarios, data = '2026-12-10') => ({
  numeroprocessocommascara: numero, numero_processo: digitos(numero), siglaTribunal: tribunal, data_disponibilizacao: data,
  nomeClasse: 'PROCEDIMENTO COMUM CÍVEL', nomeOrgao: '1ª Vara Cível', texto: 'teor que não deve ser guardado',
  destinatarios: destinatarios.map(([nome, polo]) => ({ nome, polo, comunicacao_id: 1 })),
})

const env = url => ({ INFOSIMPLES_BASE_URL: `${url}/api/v2/consultas/`, INFOSIMPLES_TOKEN: 'tk', DJEN_URL: url, PROCESSOS_RJ_DJEN: 'TJRJ,TRE-RJ' })

test('RJ: junta CPF (TJRJ, TRF2), certidão do TRT1 e DJEN por nome, sem duplicar', async () => {
  const f = falso({
    infosimples: {
      'tribunal/tjrj/processo-eproc': () => [200, [{ lista_processos: [
        { numero_processo: digitos(P1), autor: 'BANCO EXEMPLO S A', reu: 'MARINA EXEMPLO', assunto: 'Cobrança', ultimo_evento: 'Citação expedida' },
      ] }]],
      'tribunal/trf2/processo-eproc': () => [612, []],
      'tribunal/trt1/ceat': () => [200, [{ conseguiu_emitir_certidao_negativa: false, numero_certidao: '123/2026', data_expedicao: '20/12/2026', data_validade: '19/01/2027', codigo_autenticidade: 'ABC' }]],
    },
    djen: {
      TJRJ: () => [
        publicacao(P1, 'TJRJ', [['BANCO EXEMPLO S A', 'A'], ['Marina Exemplo', 'P']]),
        publicacao(P2, 'TJRJ', [['MARINA EXEMPLO', 'A'], ['LOJA EXEMPLO LTDA', 'P']], '2026-11-01'),
        publicacao(P2, 'TJRJ', [['MARINA EXEMPLO', 'A'], ['LOJA EXEMPLO LTDA', 'P']], '2026-12-01'),
        // Homônimo parcial: a busca do DJEN é aproximada, o filtro exige nome igual.
        publicacao(cnj('0809999', '2023', '8', '19', '0001'), 'TJRJ', [['MARINA EXEMPLO DA SILVA', 'P']]),
      ],
      'TRE-RJ': () => [publicacao(P3, 'TRE-RJ', [['MARINA EXEMPLO', 'P']])],
    },
  })
  const url = await ouvir(f.s)
  try {
    const a = processosRj.criar({ env: env(url) })
    const bruto = await a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo' })
    const r = validarResposta('judicial', bruto, 1e6)
    const { processos, cobertura, completo } = r.dados
    assert.equal(completo, true)
    assert.equal(r.custoCentavos, 78, 'três consultas Infosimples; DJEN é gratuito')

    assert.deepEqual(processos.map(p => p.numeroCnj).sort(), [P1, P2, P3].sort())
    const p1 = processos.find(p => p.numeroCnj === P1)
    assert.equal(p1.identificadoPor, 'cpf', 'achado pelo CPF prevalece sobre o nome')
    assert.deepEqual(p1.origens, ['cpf', 'nome'])
    assert.equal(p1.polo, 'Réu')
    assert.equal(p1.situacao, 'Último evento: Citação expedida')
    const p2 = processos.find(p => p.numeroCnj === P2)
    assert.equal(p2.identificadoPor, 'nome')
    assert.equal(p2.polo, 'Autor')
    assert.equal(p2.ultimaPublicacao, '2026-12-01', 'fica a publicação mais recente')
    assert.ok(!JSON.stringify(processos).includes('teor'), 'o texto da publicação não é guardado')
    assert.ok(!JSON.stringify(processos).includes('DA SILVA'), 'homônimo parcial descartado')

    assert.deepEqual(cobertura.map(c => `${c.tribunal}:${c.meio}:${c.situacao}`),
      ['TJRJ:cpf:ok', 'TRF2:cpf:ok', 'TRT1:certidao:ok', 'TJRJ:nome:ok', 'TRE-RJ:nome:ok'])
    assert.deepEqual(cobertura[2].certidao, { consta: true, numero: '123/2026', emitidaEm: '2026-12-20', validaAte: '2027-01-19', codigoValidacao: 'ABC' })

    // Pedidos: CPF só para a Infosimples; DJEN só recebe o nome, nunca o CPF.
    assert.ok(f.pedidos.filter(p => p.servico !== 'djen').every(p => p.p.cpf === '52998224725'))
    assert.ok(f.pedidos.filter(p => p.servico === 'djen').every(p => p.p.nomeParte === 'Marina Exemplo' && !JSON.stringify(p.p).includes('52998224725')))

    const { resumo, alertas } = consolidar({ judicial: { situacao: 'ok', ...r } }, 'Marina Exemplo')
    assert.equal(resumo.judicial.quantidade, 3)
    assert.equal(resumo.judicial.reu.length, 2)
    const codigos = alertas.map(x => x.codigo)
    assert.ok(codigos.includes('acao_trabalhista'))
    assert.ok(codigos.includes('possivel_homonimo'), 'achados só pelo nome pedem conferência')
    assert.ok(!codigos.includes('tribunal_nao_consultado'))
  } finally { await fechar(f.s) }
})

test('RJ: uma parte que falha não derruba as outras; todas falhando, a fonte falha', async () => {
  const f = falso({
    infosimples: {
      'tribunal/tjrj/processo-eproc': () => [612, []],
      'tribunal/trf2/processo-eproc': () => [605, []],
      'tribunal/trt1/ceat': () => [200, [{ conseguiu_emitir_certidao_negativa: true }]],
    },
    djen: { TJRJ: () => 429, 'TRE-RJ': () => [] },
  })
  const url = await ouvir(f.s)
  try {
    const r = validarResposta('judicial', await processosRj.criar({ env: env(url) }).consultar({ cpf: '52998224725', nome: 'Marina Exemplo' }), 1e6)
    assert.equal(r.dados.completo, false)
    assert.deepEqual(r.dados.cobertura.filter(c => c.situacao === 'falha').map(c => [c.tribunal, c.meio, c.erro]),
      [['TRF2', 'cpf', 'tempo_esgotado'], ['TJRJ', 'nome', 'limite_fornecedor']])
    const { alertas } = consolidar({ judicial: { situacao: 'ok', ...r } }, 'Marina Exemplo')
    assert.equal(alertas.filter(a => a.codigo === 'tribunal_nao_consultado').length, 2)
    assert.ok(alertas.some(a => a.codigo === 'cobertura_parcial'))
    assert.ok(!alertas.some(a => a.codigo === 'acao_trabalhista'), 'certidão negativa não gera alerta')
  } finally { await fechar(f.s) }

  const g = falso({ infosimples: { 'tribunal/tjrj/processo-eproc': () => [601, []] } })
  const url2 = await ouvir(g.s)
  try {
    const a = processosRj.criar({ env: { ...env(url2), PROCESSOS_RJ_CPF: 'TJRJ', PROCESSOS_RJ_DJEN: '' } })
    await assert.rejects(a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo' }), e => e.codigo === 'credencial_recusada')
  } finally { await fechar(g.s) }
})

test('DJEN: Justiça do Trabalho pelo nome é aceita quando configurada; configuração inválida e nome de uma palavra são recusados', async () => {
  assert.equal(processosRj.criar({ env: { INFOSIMPLES_TOKEN: 'tk', PROCESSOS_RJ_DJEN: 'TJRJ,TRT1' } }).nome, 'processos-rj')
  assert.throws(() => processosRj.criar({ env: { INFOSIMPLES_TOKEN: 'tk', PROCESSOS_RJ_DJEN: 'TRT 1' } }), /inválido/)
  assert.throws(() => processosRj.criar({ env: { INFOSIMPLES_TOKEN: 'tk', PROCESSOS_RJ_CPF: 'TJSP' } }), /sem serviço/)
  assert.throws(() => processosRj.criar({ env: { PROCESSOS_RJ_CPF: '', PROCESSOS_RJ_DJEN: '' } }), /nada a consultar/)
  assert.throws(() => processosRj.criar({ env: { PROCESSOS_RJ_CPF: 'TJRJ' } }), /INFOSIMPLES_TOKEN/)
  // Só DJEN: não precisa de token da Infosimples.
  assert.equal(processosRj.criar({ env: { PROCESSOS_RJ_CPF: '', PROCESSOS_RJ_DJEN: 'TJRJ' } }).nome, 'processos-rj')

  const TRAB = cnj('0100234', '2024', '5', '01', '0001')
  const f = falso({ infosimples: { 'tribunal/trt1/ceat': () => [200, [{ conseguiu_emitir_certidao_negativa: false }]] }, djen: { TRT1: () => [publicacao(TRAB, 'TRT1', [['MARINA EXEMPLO', 'A'], ['EMPRESA EXEMPLO LTDA', 'P']])] } })
  const url = await ouvir(f.s)
  try {
    const a = processosRj.criar({ env: { ...env(url), PROCESSOS_RJ_CPF: 'TRT1', PROCESSOS_RJ_DJEN: 'TRT1' } })
    const r = await a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo' })
    assert.deepEqual(r.dados.processos.map(p => [p.numeroCnj, p.tribunal, p.polo, p.identificadoPor]), [[TRAB, 'TRT1', 'Autor', 'nome']], 'certidão positiva + lista pelo nome')
    assert.deepEqual(r.dados.cobertura.map(c => `${c.tribunal}:${c.meio}`), ['TRT1:certidao', 'TRT1:nome'])
    await assert.rejects(criarDjen({ DJEN_URL: url }).buscarPorNome('Marina', 'TJRJ'), e => e.codigo === 'nome_insuficiente')
  } finally { await fechar(f.s) }
})

test('DJEN: pagina até o limite e marca incompleto quando sobra', async () => {
  const cheia = Array.from({ length: 100 }, (_, i) => publicacao(cnj(String(1000000 + i), '2025', '8', '19', '0001'), 'TJRJ', [['MARINA EXEMPLO', 'P']]))
  const f = falso({ djen: { TJRJ: () => ({ items: cheia, count: 250 }) } })
  const url = await ouvir(f.s)
  try {
    const r = await criarDjen({ DJEN_URL: url, DJEN_MAX_PAGINAS: '2' }).buscarPorNome('Marina Exemplo', 'TJRJ')
    assert.equal(r.completo, false)
    assert.equal(f.pedidos.length, 2)
    assert.deepEqual(f.pedidos.map(p => p.p.pagina), ['1', '2'])
    assert.equal(f.pedidos[0].p.itensPorPagina, '100')
    assert.equal(r.processos.length, 100)
  } finally { await fechar(f.s) }
})

test('nome: partículas ignoradas, grafia da Receita também é buscada, judicial espera o cadastro', async () => {
  const { chaveNome } = require('../src/cpf')
  assert.equal(chaveNome('Ana Carolina de Andrade Cabral'), chaveNome('ANA CAROLINA ANDRADE CABRAL'))
  assert.notEqual(chaveNome('Ana Carolina Cabral'), chaveNome('Ana Carolina de Andrade Cabral'))

  const f = falso({ djen: { TJRJ: q => q.nomeParte === 'MARINA EXEMPLO DOS SANTOS'
    ? [publicacao(P2, 'TJRJ', [['MARINA EXEMPLO SANTOS', 'P']])]
    : [publicacao(P1, 'TJRJ', [['Marina Exemplo', 'A']])] } })
  const url = await ouvir(f.s)
  try {
    const a = processosRj.criar({ env: { DJEN_URL: url, PROCESSOS_RJ_CPF: '', PROCESSOS_RJ_DJEN: 'TJRJ' } })
    const r = await a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo', nomes: ['Marina Exemplo', 'MARINA EXEMPLO DOS SANTOS'] })
    assert.deepEqual(r.dados.processos.map(p => p.numeroCnj).sort(), [P1, P2].sort(), 'acha pelas duas grafias')
    assert.deepEqual(f.pedidos.map(p => p.p.nomeParte), ['Marina Exemplo', 'MARINA EXEMPLO DOS SANTOS'])

    // No serviço: o nome da Receita chega ao fornecedor judicial.
    const { montar, autorizacaoValida, idOp } = require('./ajuda')
    let recebido
    const ctx = montar({ fornecedores: {
      cadastro: { nome: 'c', consultar: async () => ({ dados: { nome: 'MARINA EXEMPLO DOS SANTOS', nascimento: '1987-05-14', situacao: 'Regular' } }) },
      judicial: { nome: 'j', consultar: async p => { recebido = p.nomes; return { dados: { completo: true, processos: [] } } } },
    } })
    const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
    await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['cadastro', 'judicial'] })
    assert.deepEqual(recebido, ['Marina Exemplo', 'MARINA EXEMPLO DOS SANTOS'])
  } finally { await fechar(f.s) }
})

test('alertas: réu em cobrança/execução e titular só como autor', () => {
  const judicial = processos => ({ judicial: { situacao: 'ok', dados: { completo: true, processos } } })
  const reu = consolidar(judicial([
    { numeroCnj: P1, polo: 'Réu', classe: 'EXECUÇÃO DE TÍTULO EXTRAJUDICIAL', identificadoPor: 'cpf' },
    { numeroCnj: P2, polo: 'Réu', classe: 'Procedimento Comum Cível', identificadoPor: 'cpf' },
    { numeroCnj: P3, polo: 'Autor', classe: 'Cobrança', identificadoPor: 'cpf' },
  ]), 'Marina Exemplo').alertas
  assert.match(reu.find(a => a.codigo === 'reu_em_cobranca').mensagem, /^1 processo/)
  assert.ok(!reu.some(a => a.codigo === 'somente_autor'))
  const autor = consolidar(judicial([{ numeroCnj: P1, polo: 'Autor', classe: 'PROCEDIMENTO DO JUIZADO ESPECIAL CÍVEL', identificadoPor: 'cpf' }]), 'Marina Exemplo').alertas
  assert.ok(autor.some(a => a.codigo === 'somente_autor') && !autor.some(a => a.codigo === 'reu_em_cobranca'))
})

test('respostas fora do formato: 200 sem lista é falha cobrada (não "nada consta"); DJEN respeita o total e ignora item nulo', async () => {
  const f = falso({
    infosimples: {
      'tribunal/tjrj/processo-eproc': () => [200, [{ outra_chave: [] }]],
      'tribunal/trf2/processo-eproc': () => [612, []],
      'tribunal/trt1/ceat': () => [200, [{ conseguiu_emitir_certidao_negativa: 'sim' }]],
    },
    djen: { TJRJ: () => ({ items: [null, publicacao(P2, 'TJRJ', [['MARINA EXEMPLO', 'P']])], count: 250 }), 'TRE-RJ': () => [] },
  })
  const url = await ouvir(f.s)
  try {
    const r = await processosRj.criar({ env: env(url) }).consultar({ cpf: '52998224725', nome: 'Marina Exemplo' })
    const cob = Object.fromEntries(r.dados.cobertura.map(c => [`${c.tribunal}:${c.meio}`, c]))
    assert.equal(cob['TJRJ:cpf'].erro, 'resposta_invalida')
    assert.equal(cob['TRT1:certidao'].erro, 'resposta_invalida')
    assert.equal(r.custoCentavos, 78, 'as três chamadas foram cobradas, inclusive as de formato inválido')
    assert.equal(cob['TJRJ:nome'].completo, false, 'o total informado (250) não foi alcançado em 3 páginas')
    assert.equal(r.dados.processos.length, 1)
  } finally { await fechar(f.s) }
})

test('publicações do processo: pelo número (inclusive TRT), partes, texto limpo e cortado, canceladas de fora', async () => {
  const TRT = cnj('0100234', '2024', '5', '01', '0001')
  const item = (numero, extra = {}) => ({ ...publicacao(numero, 'TRT1', [['MARINA EXEMPLO', 'A'], ['EMPRESA EXEMPLO LTDA', 'P']], '2026-11-10'),
    tipoComunicacao: 'Intimação', tipoDocumento: 'Sentença', texto: '<p>SENTEN&Ccedil;A</p><br>JULGO <b>PROCEDENTE</b> o pedido &amp; condeno a r&#233; ' + 'x'.repeat(700), ativo: true, ...extra })
  const pedidos = []
  const s = http.createServer((req, res) => {
    const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams)
    pedidos.push(q)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ count: 4, items: [
      item(TRT, { data_disponibilizacao: '2026-10-01', tipoDocumento: 'Despacho', texto: 'Cite-se.' }),
      item(TRT),
      item(TRT, { ativo: false, texto: 'cancelada' }),
      item(cnj('0100235', '2024', '5', '01', '0001'), { texto: 'outro processo' }),
      null,
    ] }))
  })
  const url = await ouvir(s)
  try {
    const d = criarDjen({ DJEN_URL: url })
    const r = await d.publicacoesDoProcesso(digitos(TRT), { maximo: 5, maxCaracteres: 500 })
    assert.deepEqual(pedidos[0], { numeroProcesso: digitos(TRT), itensPorPagina: '100' }, 'consulta só pelo número, sem nome')
    assert.equal(r.total, 2)
    assert.deepEqual(r.partes, [{ nome: 'MARINA EXEMPLO', polo: 'Autor' }, { nome: 'EMPRESA EXEMPLO LTDA', polo: 'Réu' }])
    assert.deepEqual(r.publicacoes.map(p => `${p.data} ${p.documento}`), ['2026-11-10 Sentença', '2026-10-01 Despacho'], 'mais recente primeiro')
    assert.ok(r.publicacoes[0].texto.includes('JULGO PROCEDENTE o pedido & condeno a ré'), 'marcação removida')
    assert.equal(r.publicacoes[0].texto.length, 500)
    assert.equal(r.publicacoes[0].cortado, true)
    assert.equal(r.publicacoes[1].texto, 'Cite-se.')
    assert.ok(!JSON.stringify(r).includes('cancelada') && !JSON.stringify(r).includes('outro processo'))
    await assert.rejects(d.publicacoesDoProcesso('123'), e => e.codigo === 'numero_invalido')
  } finally { await fechar(s) }
})

test('publicações do processo: lê as páginas seguintes e avisa quando não leu todas', async () => {
  const N = cnj('0100234', '2024', '8', '19', '0001')
  const paginas = []
  const s = http.createServer((req, res) => {
    const pagina = Number(new URL(req.url, 'http://x').searchParams.get('pagina') || 1)
    paginas.push(pagina)
    const quantos = pagina < 3 ? 100 : 7
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ count: 207, items: Array.from({ length: quantos }, (_, i) => ({ ...publicacao(N, 'TJRJ', [['MARINA EXEMPLO', 'A']]), id: pagina * 1000 + i, texto: 'Cite-se.', ativo: true })) }))
  })
  const url = await ouvir(s)
  try {
    const r = await criarDjen({ DJEN_URL: url }).publicacoesDoProcesso(digitos(N))
    assert.deepEqual(paginas, [1, 2, 3])
    assert.equal(r.total, 207)
    assert.equal(r.totalParcial, undefined)
    const curto = await criarDjen({ DJEN_URL: url, DJEN_MAX_PAGINAS: '2' }).publicacoesDoProcesso(digitos(N))
    assert.equal(curto.total, 200)
    assert.equal(curto.totalParcial, true)
  } finally { await fechar(s) }
})

test('RJ: cadastro de improbidade do CNJ (CNIA) entra como certidão quando configurado', async () => {
  let registros = 0, forcada = null
  const f = falso({ infosimples: { 'cnj/improbidade': () => forcada ?? [200, [{ certidao_negativa: registros === 0, certidao_positiva: registros > 0, registros, registros_lista: Array.from({ length: registros }, () => ({})) }]] } })
  const url = await ouvir(f.s)
  try {
    const a = processosRj.criar({ env: { ...env(url), PROCESSOS_RJ_CPF: 'TJRJ,CNIA', PROCESSOS_RJ_DJEN: '' } })
    let r = validarResposta('judicial', await a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo' }), 1e6)
    assert.deepEqual(r.dados.cobertura.find(c => c.tribunal === 'CNIA'), { tribunal: 'CNIA', meio: 'certidao', situacao: 'ok', certidao: { consta: false }, quantidade: 0 })
    assert.ok(!consolidar({ judicial: { situacao: 'ok', dados: r.dados } }, 'Marina Exemplo').alertas.some(x => ['improbidade', 'acao_trabalhista'].includes(x.codigo)))
    registros = 2
    r = validarResposta('judicial', await a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo' }), 1e6)
    const codigos = consolidar({ judicial: { situacao: 'ok', dados: r.dados } }, 'Marina Exemplo').alertas.map(x => x.codigo)
    assert.ok(codigos.includes('improbidade') && !codigos.includes('acao_trabalhista'))
    // Resposta contraditória (negativa com registros, em texto) não vira "nada consta" nem "consta": falha.
    forcada = [200, [{ certidao_negativa: true, certidao_positiva: false, registros: '2' }]]
    r = validarResposta('judicial', await a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo' }), 1e6)
    assert.equal(r.dados.cobertura.find(c => c.tribunal === 'CNIA').erro, 'resposta_invalida')
  } finally { await fechar(f.s) }
})

test('publicações do processo: página repetida não conta duas vezes; total informado decide se leu tudo', async () => {
  const N = cnj('0100234', '2024', '8', '19', '0001')
  let modo = 'ignora-pagina', pedidos = 0
  const s = http.createServer((req, res) => {
    pedidos++
    const pagina = Number(new URL(req.url, 'http://x').searchParams.get('pagina') || 1)
    const item = i => ({ ...publicacao(N, 'TJRJ', [['MARINA EXEMPLO', 'A']]), id: i, texto: `Despacho ${i}`, ativo: true })
    res.setHeader('content-type', 'application/json')
    // Servidor que ignora "pagina" devolve sempre os mesmos 100; o outro entrega 50 por página de 150.
    res.end(JSON.stringify(modo === 'ignora-pagina' ? { count: 300, items: Array.from({ length: 100 }, (_, i) => item(i)) }
      : { count: 150, items: Array.from({ length: pagina <= 3 ? 50 : 0 }, (_, i) => item(pagina * 100 + i)) }))
  })
  const url = await ouvir(s)
  try {
    let r = await criarDjen({ DJEN_URL: url }).publicacoesDoProcesso(digitos(N), { maximo: 5 })
    assert.equal(r.total, 100, 'repetidas não contam')
    assert.equal(new Set(r.publicacoes.map(p => p.texto)).size, 5)
    assert.equal(pedidos, 2, 'para quando a página não traz nada novo')
    modo = 'cinquenta'
    r = await criarDjen({ DJEN_URL: url }).publicacoesDoProcesso(digitos(N))
    assert.equal(r.total, 150)
    assert.equal(r.totalParcial, undefined)
  } finally { await fechar(s) }
})

test('RJ: listas do TCU pelo CPF; resposta com registro de outra pessoa (filtro ignorado) é recusada', async () => {
  const CPF_T = '52998224725'
  let modo = 'nada'
  const pedidos = []
  const tcu = http.createServer((req, res) => {
    let corpo = ''
    req.on('data', c => { corpo += c })
    req.on('end', () => {
      pedidos.push({ metodo: req.method, caminho: req.url, corpo: JSON.parse(corpo) })
      res.setHeader('content-type', 'application/json')
      const meu = { nome: 'MARINA EXEMPLO', numeroRegistro: '529.982.247-25', numeroAcordaoFormatado: '1/2024-PL' }
      if (modo === 'consta' && req.url.endsWith('responsaveis-contas-irregulares')) return res.end(JSON.stringify([meu, meu]))
      // Como o serviço real faz quando não reconhece o filtro: devolve a lista inteira.
      if (modo === 'lista-inteira' && req.url.endsWith('responsaveis-inabilitados')) return res.end(JSON.stringify([meu, { nome: 'OUTRA PESSOA', numeroRegistro: '111.444.777-35' }]))
      res.end('[]')
    })
  })
  const f = falso()
  const [url, urlTcu] = [await ouvir(f.s), await ouvir(tcu)]
  try {
    const a = processosRj.criar({ env: { ...env(url), TCU_URL: urlTcu, PROCESSOS_RJ_CPF: 'TJRJ,TCU', PROCESSOS_RJ_DJEN: '' } })
    const consultar = async () => validarResposta('judicial', await a.consultar({ cpf: CPF_T, nome: 'Marina Exemplo' }), 1e6)
    let r = await consultar()
    assert.deepEqual(r.dados.cobertura.find(c => c.tribunal === 'TCU'), { tribunal: 'TCU', meio: 'certidao', situacao: 'ok', certidao: { consta: false }, quantidade: 0 })
    assert.equal(pedidos.length, 4)
    assert.ok(pedidos.every(p => p.metodo === 'POST' && p.corpo.cpf === CPF_T && Object.keys(p.corpo).length === 1), 'o CPF nunca vai vazio: sem filtro o serviço devolve a lista inteira')
    assert.equal(r.custoCentavos, 26, 'o TCU não tem custo')
    modo = 'consta'
    r = await consultar()
    assert.deepEqual(r.dados.cobertura.find(c => c.tribunal === 'TCU'), { tribunal: 'TCU', meio: 'certidao', situacao: 'ok', certidao: { consta: true, listas: ['contasIrregulares'] }, quantidade: 2 })
    const alertas = consolidar({ judicial: { situacao: 'ok', dados: r.dados } }, 'Marina Exemplo').alertas
    assert.ok(alertas.some(x => x.codigo === 'sancao_tcu' && x.mensagem.includes('contas julgadas irregulares')) && !alertas.some(x => x.codigo === 'acao_trabalhista'))
    modo = 'lista-inteira'
    r = await consultar()
    assert.deepEqual(r.dados.cobertura.find(c => c.tribunal === 'TCU'), { tribunal: 'TCU', meio: 'certidao', situacao: 'falha', erro: 'resposta_invalida' })
    assert.equal(r.dados.completo, true, 'cadastro de sanção que falha não torna a lista de processos incompleta')
    const depois = consolidar({ judicial: { situacao: 'ok', dados: r.dados } }, 'Marina Exemplo').alertas.map(x => x.codigo)
    assert.ok(depois.includes('cadastro_nao_consultado') && !depois.includes('tribunal_nao_consultado') && !depois.includes('cobertura_parcial'))
  } finally { await fechar(f.s); await fechar(tcu) }
})

test('RJ: PROCESSOS_RJ_DJEN=BRASIL busca pelo nome em todos os tribunais numa consulta só', async () => {
  const SP = cnj('1002003', '2023', '8', '26', '0100'), RJ = cnj('0100235', '2024', '8', '19', '0001')
  const pedidos = []
  const s = http.createServer((req, res) => {
    const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams)
    pedidos.push(q)
    res.setHeader('content-type', 'application/json')
    const itens = [{ ...publicacao(SP, 'TJSP', [['MARINA EXEMPLO', 'P']]) }, { ...publicacao(RJ, 'TJRJ', [['MARINA EXEMPLO', 'A']]) }, { ...publicacao(RJ, 'constructor', [['OUTRA PESSOA', 'A']]) }]
    res.end(JSON.stringify({ status: 'success', count: itens.length, items: itens }))
  })
  const url = await ouvir(s)
  try {
    assert.throws(() => processosRj.criar({ env: { INFOSIMPLES_TOKEN: 'tk', DJEN_URL: url, PROCESSOS_RJ_CPF: '', PROCESSOS_RJ_DJEN: 'BRASIL,TJRJ' } }), /BRASIL já cobre/)
    const a = processosRj.criar({ env: { INFOSIMPLES_TOKEN: 'tk', DJEN_URL: url, PROCESSOS_RJ_CPF: '', PROCESSOS_RJ_DJEN: 'BRASIL' } })
    const r = validarResposta('judicial', await a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo' }), 1e6)
    assert.equal(pedidos.length, 1)
    assert.equal(pedidos[0].siglaTribunal, undefined, 'sem filtro de tribunal')
    assert.deepEqual(r.dados.processos.map(p => [p.numeroCnj, p.tribunal, p.polo]).sort(), [[RJ, 'TJRJ', 'Autor'], [SP, 'TJSP', 'Réu']].sort())
    assert.deepEqual(r.dados.cobertura, [{ tribunal: 'BRASIL', meio: 'nome', situacao: 'ok', quantidade: 2 }])
  } finally { await fechar(s) }
})

test('publicações do processo: o desfecho é procurado em todas as lidas, não só nas guardadas', async () => {
  const N = cnj('0100236', '2024', '8', '19', '0001')
  const s = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    const item = (id, data, tipoDocumento, texto) => ({ ...publicacao(N, 'TJRJ', [['MARINA EXEMPLO', 'A']]), id, data_disponibilizacao: data, tipoDocumento, texto, ativo: true })
    const itens = [...Array.from({ length: 6 }, (_, i) => item(100 + i, `2025-0${6 - i}-10`, 'Despacho', 'Intime-se.')),
      item(1, '2024-11-12', 'Sentença', 'Ante o exposto, JULGO IMPROCEDENTE o pedido de JOAO TERCEIRO, CPF 111.444.777-35.')]
    res.end(JSON.stringify({ status: 'success', count: itens.length, items: itens }))
  })
  const url = await ouvir(s)
  try {
    const r = await criarDjen({ DJEN_URL: url }).publicacoesDoProcesso(digitos(N), { maximo: 2, cpf: '52998224725', nomes: ['Marina Exemplo'] })
    assert.equal(r.publicacoes.length, 2)
    assert.ok(!r.publicacoes.some(p => p.texto.includes('IMPROCEDENTE')), 'a sentença não está entre as guardadas')
    assert.equal(r.desfecho.tipo, 'improcedente')
    assert.equal(r.desfecho.data, '2024-11-12')
    assert.ok(r.desfecho.trecho.includes('[CPF omitido]') && !r.desfecho.trecho.includes('111.444'))
    const { resumirProcessoEmTexto } = require('../src/resumo-processo')
    const resumo = resumirProcessoEmTexto({ numeroCnj: N, tribunal: 'TJRJ', polo: 'Réu' }, { publicacoes: r.publicacoes, desfechoLido: r.desfecho }, ['Marina Exemplo'])
    assert.equal(resumo.desfecho.paraOTitular, 'favoravel', 'o lado é recalculado pela posição do titular')
    // Valor adulterado no que foi guardado não vira rótulo.
    assert.equal(resumirProcessoEmTexto({ numeroCnj: N, polo: 'Réu' }, { desfechoLido: { tipo: 'constructor' } }, []).desfecho, undefined)
  } finally { await fechar(s) }
})

test('RJ: uma lista do TCU fora do ar não apaga o registro achado em outra; sem registro, não vira "nada consta"', async () => {
  let fora = 'responsaveis-fins-eleitorais', consta = true
  const tcu = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (req.url.endsWith(fora)) { res.statusCode = 503; return res.end() }
      res.setHeader('content-type', 'application/json')
      // Registro numérico: o zero à esquerda do CPF se perde e é reposto na comparação.
      res.end(consta && req.url.endsWith('responsaveis-inabilitados') ? JSON.stringify([{ numeroRegistro: 1144477735 }]) : '[]')
    })
  })
  const f = falso()
  const [url, urlTcu] = [await ouvir(f.s), await ouvir(tcu)]
  try {
    // TCU_URL só é conferida quando o TCU está na lista.
    processosRj.criar({ env: { ...env(url), TCU_URL: 'http://tcu.exemplo.invalid', PROCESSOS_RJ_CPF: 'TJRJ', PROCESSOS_RJ_DJEN: '' } })
    const a = processosRj.criar({ env: { ...env(url), TCU_URL: urlTcu, PROCESSOS_RJ_CPF: 'TJRJ,TCU', PROCESSOS_RJ_DJEN: '' } })
    let r = validarResposta('judicial', await a.consultar({ cpf: '01144477735', nome: 'Marina Exemplo' }), 1e6)
    let c = r.dados.cobertura.find(x => x.tribunal === 'TCU')
    assert.equal(c.situacao, 'ok')
    assert.deepEqual(c.certidao, { consta: true, listas: ['inabilitados'], listasNaoConsultadas: 1 })
    consta = false
    r = validarResposta('judicial', await a.consultar({ cpf: '01144477735', nome: 'Marina Exemplo' }), 1e6)
    c = r.dados.cobertura.find(x => x.tribunal === 'TCU')
    assert.deepEqual([c.situacao, c.erro], ['falha', 'http_503'])
  } finally { await fechar(f.s); await fechar(tcu) }
})

test('RJ (BRASIL): tribunal e polo vêm da origem; sigla que não é texto não derruba; falha na segunda grafia mantém o achado', async () => {
  const RJ = cnj('0100237', '2024', '8', '19', '0001'), OUTRO = cnj('0100238', '2024', '8', '19', '0001')
  let modo = 'normal'
  const pedidos = []
  const s = http.createServer((req, res) => {
    const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams)
    pedidos.push(q)
    res.setHeader('content-type', 'application/json')
    if (modo === 'segunda-falha' && pedidos.length > 1) { res.statusCode = 429; return res.end('{}') }
    if (modo === 'repetida') return res.end(JSON.stringify({ status: 'success', count: 250, items: Array.from({ length: 100 }, (_, i) => ({ ...publicacao(RJ, 'TJRJ', [['MARINA EXEMPLO', 'P']]), id: i })) }))
    const itens = [
      // Recurso no tribunal superior, mais recente e com o polo invertido: não toma o lugar da origem.
      { ...publicacao(RJ, 'STJ', [['MARINA EXEMPLO', 'A']], '2026-06-01'), id: 1 },
      { ...publicacao(RJ, 'TJRJ', [['MARINA EXEMPLO', 'P']], '2024-05-01'), id: 2 },
      { ...publicacao(OUTRO, ['TJRJ'], [['MARINA EXEMPLO', 'P']]), id: 3 },
    ]
    res.end(JSON.stringify({ status: 'success', count: itens.length, items: itens }))
  })
  const url = await ouvir(s)
  const novo = () => processosRj.criar({ env: { INFOSIMPLES_TOKEN: 'tk', DJEN_URL: url, PROCESSOS_RJ_CPF: '', PROCESSOS_RJ_DJEN: 'BRASIL' } })
  try {
    let r = validarResposta('judicial', await novo().consultar({ cpf: '52998224725', nome: 'Marina Exemplo' }), 1e6)
    assert.deepEqual(r.dados.processos.map(p => [p.numeroCnj, p.tribunal, p.polo]).sort(), [[RJ, 'TJRJ', 'Réu'], [OUTRO, 'TJRJ', 'Réu']].sort())
    // Duas grafias: a segunda recebe 429; fica o que a primeira achou, marcado como incompleto.
    modo = 'segunda-falha'; pedidos.length = 0
    r = validarResposta('judicial', await novo().consultar({ cpf: '52998224725', nome: 'Marina Exemplo', nomes: ['Marina Souza Exemplo'] }), 1e6)
    assert.equal(r.dados.processos.length, 2)
    assert.equal(r.dados.completo, false)
    assert.equal(r.dados.cobertura[0].situacao, 'ok')
    // Servidor que repete a mesma página: não conta como lista completa.
    modo = 'repetida'; pedidos.length = 0
    r = validarResposta('judicial', await novo().consultar({ cpf: '52998224725', nome: 'Marina Exemplo' }), 1e6)
    assert.equal(r.dados.completo, false)
    assert.equal(pedidos.length, 2, 'parou na página repetida')
  } finally { await fechar(s) }
})

test('RJ (BRASIL): sigla do diário diferente da derivada do número ainda conta como tribunal de origem', async () => {
  // Número da Justiça Eleitoral do DF: o DataJud chama de TRE-DFT, o diário de TRE-DF.
  const N = cnj('0600123', '2024', '6', '07', '0001')
  const s = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    const itens = [{ ...publicacao(N, 'TSE', [['MARINA EXEMPLO', 'A']], '2026-06-01'), id: 1 }, { ...publicacao(N, 'TRE-DF', [['MARINA EXEMPLO', 'P']], '2024-05-01'), id: 2 }]
    res.end(JSON.stringify({ status: 'success', count: itens.length, items: itens }))
  })
  const url = await ouvir(s)
  try {
    const a = processosRj.criar({ env: { INFOSIMPLES_TOKEN: 'tk', DJEN_URL: url, PROCESSOS_RJ_CPF: '', PROCESSOS_RJ_DJEN: 'BRASIL' } })
    const r = validarResposta('judicial', await a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo' }), 1e6)
    assert.deepEqual(r.dados.processos.map(p => [p.tribunal, p.polo]), [['TRE-DFT', 'Réu']])
  } finally { await fechar(s) }
})
