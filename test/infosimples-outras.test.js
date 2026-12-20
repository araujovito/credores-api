'use strict'
// Cadastro (Receita/CPF) e dívidas (PGFN + CNDT) pela Infosimples, contra servidor
// que devolve o formato das respostas reais obtidas em 18/12/2026 (dados fictícios).
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const receita = require('../src/fornecedores/infosimples-receita-cpf')
const dividas = require('../src/fornecedores/infosimples-dividas')
const { centavosDe } = require('../src/fornecedores/infosimples')
const { validarResposta } = require('../src/fornecedores/contrato')
const { consolidar } = require('../src/consolidar')

const ouvir = s => new Promise(ok => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${s.address().port}`)))
const fechar = s => new Promise(ok => s.close(ok))
const cobrados = [200, 606, 607, 608, 611, 612, 619, 620]

function falso(respostas) {
  const pedidos = []
  const s = http.createServer((req, res) => {
    let corpo = ''
    req.on('data', c => { corpo += c })
    req.on('end', () => {
      const servico = req.url.replace(/^\/api\/v2\/consultas\//, '')
      const p = Object.fromEntries(new URLSearchParams(corpo))
      pedidos.push({ servico, p })
      const [code, data, errors = []] = respostas[servico](p)
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ code, code_message: '...', errors, header: { billable: cobrados.includes(code), price: cobrados.includes(code) ? (servico.includes('pgfn') ? '0.32' : '0.26') : '0.0' }, data, site_receipts: [] }))
    })
  })
  return { s, pedidos }
}

test('centavos a partir dos formatos de valor', () => {
  assert.equal(centavosDe('R$ 1.234,56'), 123456)
  assert.equal(centavosDe('1234.56'), 123456)
  assert.equal(centavosDe(12.5), 1250)
  assert.equal(centavosDe(''), null)
  assert.equal(centavosDe('não informado'), null)
})

test('Receita/CPF: converte datas e situação, confere o CPF e exige nascimento', async () => {
  const f = falso({ 'receita-federal/cpf': p => p.birthdate === '1987-05-14'
    ? [200, [{ ano_obito: null, consulta_comprovante: '1F23.C45D.CE6C.7890', cpf: '529.982.247-25', data_inscricao: '10/01/2005', data_nascimento: '14/05/1987',
        nome: 'MARINA EXEMPLO', nome_social: '', normalizado_ano_obito: 0, normalizado_cpf: p.cpf, normalizado_data_nascimento: '14/05/1987', situacao_cadastral: 'REGULAR' }]]
    : [608, [], ['Data de nascimento divergente']] })
  const url = await ouvir(f.s)
  try {
    const a = receita.criar({ env: { INFOSIMPLES_BASE_URL: `${url}/api/v2/consultas/`, INFOSIMPLES_TOKEN: 'tk' } })
    const r = validarResposta('cadastro', await a.consultar({ cpf: '52998224725', nascimento: '1987-05-14' }), 1e6)
    assert.deepEqual(r.dados, { nome: 'MARINA EXEMPLO', nascimento: '1987-05-14', situacao: 'Regular', inscricao: '2005-01-10', codigoComprovante: '1F23.C45D.CE6C.7890' })
    assert.equal(r.custoCentavos, 26)
    assert.deepEqual(f.pedidos[0].p, { token: 'tk', timeout: '85', cpf: '52998224725', birthdate: '1987-05-14' })
    await assert.rejects(a.consultar({ cpf: '52998224725', nascimento: '1990-01-01' }), e => e.codigo === 'dados_recusados_pela_fonte' && e.custoCentavos === 26)
    await assert.rejects(a.consultar({ cpf: '52998224725' }), e => e.codigo === 'nascimento_obrigatorio')
    assert.equal(f.pedidos.length, 2)
  } finally { await fechar(f.s) }
})

test('Dívidas: 612 da PGFN é "não consta", CNDT lida, falha parcial não derruba a outra parte', async () => {
  let modo = 'limpo'
  const f = falso({
    'receita-federal/pgfn/devedores': () => modo === 'devedor'
      ? [200, [{ nome: 'MARINA EXEMPLO', total_divida: 'R$ 5.234,10', total_tributario: 'R$ 5.234,10', total_nao_tributario: 'R$ 0,00', naturezas_debitos: ['IRPF'] }]]
      : [612, [], ['Nenhum devedor encontrado']],
    'tribunal/tst/cndt': () => modo === 'devedor'
      ? [200, [{ consta: true, conseguiu_emitir_certidao_negativa: false, certidao_codigo: '123456789/2026', total_de_processos: '2', processos_encontrados: ['0000001-11.2020.5.01.0001', { numero: '0000002-22.2021.5.01.0002' }], validade_data: '16/06/2027' }]]
      : modo === 'cndt-fora' ? [615, []] : [200, [{ consta: false, conseguiu_emitir_certidao_negativa: true, certidao_codigo: '1/2026', total_de_processos: '', processos_encontrados: [], validade_data: '16/06/2027' }]],
  })
  const url = await ouvir(f.s)
  try {
    const a = dividas.criar({ env: { INFOSIMPLES_BASE_URL: `${url}/api/v2/consultas/`, INFOSIMPLES_TOKEN: 'tk' } })
    let r = validarResposta('dividas', await a.consultar({ cpf: '52998224725' }), 1e6)
    assert.deepEqual(r.dados.pgfn, { situacao: 'ok', consta: false })
    assert.deepEqual(r.dados.trabalhista, { situacao: 'ok', consta: false, totalProcessos: 0, processos: [], certidao: '1/2026', validaAte: '2027-06-16' })
    assert.equal(r.custoCentavos, 58)

    modo = 'devedor'
    r = validarResposta('dividas', await a.consultar({ cpf: '52998224725' }), 1e6)
    assert.equal(r.dados.pgfn.totalCentavos, 523410)
    assert.deepEqual(r.dados.trabalhista.processos, ['0000001-11.2020.5.01.0001', '0000002-22.2021.5.01.0002'])
    const { alertas } = consolidar({ dividas: { situacao: 'ok', dados: r.dados } }, 'Marina Exemplo')
    assert.ok(alertas.some(x => x.codigo === 'divida_ativa_uniao' && x.mensagem.includes('5.234,10')))
    assert.ok(alertas.some(x => x.codigo === 'debito_trabalhista' && x.mensagem.includes('2 processo')))

    modo = 'cndt-fora'
    r = validarResposta('dividas', await a.consultar({ cpf: '52998224725' }), 1e6)
    assert.equal(r.dados.trabalhista.situacao, 'falha')
    assert.equal(r.dados.pgfn.situacao, 'ok')
    assert.ok(consolidar({ dividas: { situacao: 'ok', dados: r.dados } }, 'X').alertas.some(x => x.codigo === 'consulta_parcial'))
  } finally { await fechar(f.s) }
})

test('timeout enviado à Infosimples nunca fica abaixo de 15 s e 604 é erro de integração', async () => {
  const f = falso({ 'receita-federal/cpf': p => Number(p.timeout) < 15 ? [604, [], ['timeout deve ser maior ou igual a 15']] : [606, []] })
  const url = await ouvir(f.s)
  try {
    const a = receita.criar({ env: { INFOSIMPLES_BASE_URL: `${url}/api/v2/consultas/`, INFOSIMPLES_TOKEN: 'tk', TEMPO_LIMITE_MS: '15000' } })
    // O limite que o serviço manda no pedido é o que vale; TEMPO_LIMITE_MS genérico (15 s) não encurta a chamada à Infosimples.
    await assert.rejects(a.consultar({ cpf: '52998224725', nascimento: '1987-05-14', limiteMs: 15000 }), e => e.codigo === 'dados_recusados_pela_fonte')
    assert.equal(f.pedidos[0].p.timeout, '15')
    await assert.rejects(a.consultar({ cpf: '52998224725', nascimento: '1987-05-14' }), e => e.codigo === 'dados_recusados_pela_fonte')
    assert.equal(f.pedidos[1].p.timeout, '85')
  } finally { await fechar(f.s) }
})

test('Dívidas: dívida ativa do Estado do RJ é opcional; 612 é "não consta"; positiva conta registros e soma se houver valor', async () => {
  let modo = 'limpo'
  const f = falso({
    'receita-federal/pgfn/devedores': () => [612, []],
    'tribunal/tst/cndt': () => [200, [{ consta: false, total_de_processos: '', processos_encontrados: [] }]],
    'pge/rj/divida-ativa': () => modo === 'limpo' ? [612, []] : modo === 'fora' ? [615, []] : modo === 'vazio' ? [200, []] : modo === 'estranho' ? [200, ['texto', null, 5]]
      : [200, [{ cda: '2020/123', natureza: 'IPVA', valor_total: 'R$ 1.200,50' }, { cda: '2021/456', natureza: 'ICMS', valor_total: 'R$ 300,00' }]],
  })
  const url = await ouvir(f.s)
  const base = { INFOSIMPLES_BASE_URL: `${url}/api/v2/consultas/`, INFOSIMPLES_TOKEN: 'tk' }
  try {
    // Desligado (padrão): o serviço não é chamado.
    let r = validarResposta('dividas', await dividas.criar({ env: base }).consultar({ cpf: '52998224725' }), 1e6)
    assert.equal(r.dados.estadualRj, undefined)
    assert.ok(!f.pedidos.some(p => p.servico === 'pge/rj/divida-ativa'))
    assert.throws(() => dividas.criar({ env: { ...base, DIVIDAS_PGE_RJ: 'sim' } }), /DIVIDAS_PGE_RJ/)

    const a = dividas.criar({ env: { ...base, DIVIDAS_PGE_RJ: 'ativado' } })
    r = validarResposta('dividas', await a.consultar({ cpf: '52998224725' }), 1e6)
    assert.deepEqual(r.dados.estadualRj, { situacao: 'ok', consta: false })
    modo = 'devedor'
    r = validarResposta('dividas', await a.consultar({ cpf: '52998224725' }), 1e6)
    assert.deepEqual(r.dados.estadualRj, { situacao: 'ok', consta: true, registros: 2, totalCentavos: 150050 })
    // Só o 612 é "nada consta": 200 sem dados ou com itens que não são registros é resposta fora do formato.
    for (const m of ['vazio', 'estranho']) {
      modo = m
      const x = validarResposta('dividas', await a.consultar({ cpf: '52998224725' }), 1e6)
      assert.deepEqual(x.dados.estadualRj, { situacao: 'falha', erro: 'resposta_invalida' }, m)
    }
    modo = 'devedor'
    const c = consolidar({ dividas: { situacao: 'ok', dados: r.dados } }, 'Marina Exemplo')
    assert.ok(c.alertas.some(x => x.codigo === 'divida_ativa_estadual' && x.mensagem.includes('2 registro') && x.mensagem.includes('1.500,50')))
    assert.equal(c.resumo.dividas.estadualRj.registros, 2)
    modo = 'fora'
    r = validarResposta('dividas', await a.consultar({ cpf: '52998224725' }), 1e6)
    assert.equal(r.dados.estadualRj.situacao, 'falha')
    assert.ok(consolidar({ dividas: { situacao: 'ok', dados: r.dados } }, 'X').alertas.some(x => x.codigo === 'consulta_parcial' && x.mensagem.includes('Estado do RJ')))
  } finally { await fechar(f.s) }
})
