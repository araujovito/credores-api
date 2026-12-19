'use strict'
// Módulo Infosimples (certidão PF) contra servidor que reproduz as respostas
// da documentação da Infosimples.
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const infosimples = require('../src/fornecedores/infosimples-pf')
const { pdfSimples } = require('../src/fornecedores/simulado')
const { montar, autorizacaoValida, idOp } = require('./ajuda')
const { carregarFornecedores } = require('../src/fornecedores')
const { criarServico } = require('../src/servico')
const { abrirBanco } = require('../src/banco')

const ouvir = s => new Promise(ok => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${s.address().port}`)))
const fechar = s => new Promise(ok => s.close(ok))

function infosimplesFalso() {
  const estado = { pedidos: [] }
  let base
  const resposta = (code, extra = {}) => ({
    code, code_message: '...', errors: [],
    header: { service: 'antecedentes-criminais/pf/emit', billable: [200, 606, 607, 608, 611, 612, 619, 620].includes(code), price: code === 200 ? '0.24' : null },
    data_count: 0, data: [], site_receipts: [], ...extra,
  })
  const s = http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/recibo.pdf') {
      res.writeHead(302, { location: '/arquivo/recibo.pdf' }); return res.end()
    }
    if (req.method === 'GET' && req.url === '/arquivo/recibo.pdf') {
      const pdf = pdfSimples(['Certidao PF']); res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': pdf.length }); return res.end(pdf)
    }
    let corpo = ''
    req.on('data', c => { corpo += c })
    req.on('end', () => {
      const p = Object.fromEntries(new URLSearchParams(corpo))
      estado.pedidos.push({ tipo: req.headers['content-type'], p })
      let r
      if (p.token !== 'tk') r = resposta(601)
      else if (p.nome === 'Captcha') r = resposta(610)
      else if (p.nome === 'Ninguem') r = resposta(612, { errors: ['Nenhum registro foi localizado com os parâmetros informados'] })
      else if (p.nome === 'Homonimo') r = resposta(620, { errors: ['A consulta não pode ser realizada pelo site usando os parâmetros informados. Entre em contato com um posto de atendimento.'] })
      else r = resposta(200, {
        data_count: 1,
        data: [{
          certidao_codigo: '1111111111111', conseguiu_emitir_certidao_negativa: p.nome !== 'Negativa Falhou',
          emissao_data: '21/12/2023', emissao_datahora: '21/12/2023 às 15:20:32',
          mensagem: 'A Polícia Federal CERTIFICA ... NÃO CONSTA condenação com trânsito em julgado ...',
          numero: '1111111111111', validade_data: '20/03/2024', site_receipt: `${base}/recibo.pdf`,
        }],
        site_receipts: [`${base}/recibo.pdf`],
      })
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(r))
    })
  })
  return { s, estado, definirBase: b => { base = b } }
}

test('Infosimples PF: emissão, comprovante, não emitida, erros e custo', async () => {
  const f = infosimplesFalso()
  const url = await ouvir(f.s); f.definirBase(url)
  try {
    const env = { INFOSIMPLES_URL: `${url}/api/v2/consultas/antecedentes-criminais/pf/emit`, INFOSIMPLES_TOKEN: 'tk', TEMPO_LIMITE_MS_CRIMINAL: '90000' }
    const a = infosimples.criar({ env })
    const r = await a.consultar({ cpf: '52998224725', nome: 'Marina Exemplo', nascimento: '1987-05-14', nomeMae: 'Mae Exemplo' })
    assert.equal(r.dados.resultado, 'nada_consta')
    assert.equal(r.dados.emitidaEm, '2023-12-21')
    assert.equal(r.dados.validaAte, '2024-03-20')
    assert.equal(r.dados.codigoValidacao, '1111111111111')
    assert.equal(r.custoCentavos, 24)
    assert.equal(r.documentos[0].tipo, 'application/pdf')
    assert.equal(r.documentos[0].conteudo.subarray(0, 5).toString(), '%PDF-')
    const { p, tipo } = f.estado.pedidos[0]
    assert.equal(tipo, 'application/x-www-form-urlencoded')
    assert.deepEqual(p, { token: 'tk', nome: 'Marina Exemplo', birthdate: '1987-05-14', cpf: '52998224725', timeout: '85', nome_mae: 'Mae Exemplo' })

    assert.equal((await a.consultar({ cpf: '52998224725', nome: 'Negativa Falhou', nascimento: '1987-05-14', nomeMae: 'M' })).dados.resultado, 'nao_emitida')
    assert.equal((await a.consultar({ cpf: '52998224725', nome: 'Homonimo', nascimento: '1987-05-14', nomeMae: 'M' })).dados.resultado, 'nao_emitida')
    await assert.rejects(a.consultar({ cpf: '52998224725', nome: 'Ninguem', nascimento: '1987-05-14', nomeMae: 'M' }), e => e.codigo === 'sem_resultado' && e.custoCentavos === null)
    await assert.rejects(a.consultar({ cpf: '52998224725', nome: 'Captcha', nascimento: '1987-05-14', nomeMae: 'M' }), e => e.codigo === 'fonte_indisponivel' && e.custoCentavos === undefined)
    await assert.rejects(infosimples.criar({ env: { ...env, INFOSIMPLES_TOKEN: 'x' } }).consultar({ cpf: '1', nome: 'A', nascimento: '1987-05-14', nomeMae: 'M' }), e => e.codigo === 'credencial_recusada')

    const antes = f.estado.pedidos.length
    await assert.rejects(a.consultar({ cpf: '52998224725', nome: 'A', nomeMae: 'M' }), e => e.codigo === 'nascimento_obrigatorio')
    await assert.rejects(a.consultar({ cpf: '52998224725', nome: 'A', nascimento: '1987-05-14' }), e => e.codigo === 'nome_mae_obrigatorio')
    assert.equal(f.estado.pedidos.length, antes, 'sem nascimento não pode chamar')
    assert.throws(() => infosimples.criar({ env: {} }), /INFOSIMPLES_TOKEN/)
  } finally { await fechar(f.s) }
})

test('serviço com Infosimples: certidão não emitida vira alerta, nunca "consta"', async () => {
  const f = infosimplesFalso()
  const url = await ouvir(f.s); f.definirBase(url)
  try {
    const { config } = montar({ env: {
      MODO: 'producao', FONTE_CRIMINAL: 'infosimples-pf', INFOSIMPLES_TOKEN: 'tk', TEMPO_LIMITE_MS_CRIMINAL: '90000',
      INFOSIMPLES_URL: `${url}/api/v2/consultas/antecedentes-criminais/pf/emit`,
    }, fornecedores: {} })
    assert.equal(config.tempoLimitePorFonte.criminal, 90000)
    assert.equal(config.tempoLimitePorFonte.cadastro, 300)
    const servico = criarServico({ db: abrirBanco(':memory:'), config, fornecedores: carregarFornecedores(config) })
    const aut = servico.registrarAutorizacao('ana', autorizacaoValida({ nome: 'Homonimo', nomeMae: 'Mae Exemplo', escopos: ['criminal'] }))
    const a = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['criminal'], idOperacao: idOp() })
    assert.equal(a.fontes.criminal.dados.resultado, 'nao_emitida')
    assert.ok(a.alertas.some(x => x.codigo === 'certidao_nao_emitida'))
    assert.ok(!a.alertas.some(x => x.codigo === 'certidao_positiva'))

    const aut2 = servico.registrarAutorizacao('ana', autorizacaoValida({ nomeMae: 'Mae Exemplo', escopos: ['criminal'] }))
    const b = await servico.executarAnalise('ana', { autorizacaoId: aut2.id, fontes: ['criminal'], idOperacao: idOp() })
    assert.equal(b.fontes.criminal.dados.resultado, 'nada_consta')
    assert.equal(servico.obterDocumento('ana', b.id, b.fontes.criminal.documentos[0].id).conteudo.subarray(0, 5).toString(), '%PDF-')
    const m = servico.metricas('admin', {})
    assert.equal(m.chamadasFornecedor.find(c => c.situacao === 'ok').custo_informado_centavos, 24)
  } finally { await fechar(f.s) }
})
