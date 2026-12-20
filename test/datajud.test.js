'use strict'
// DataJud contra um servidor falso no formato da resposta real (Elasticsearch:
// hits.hits[]._source), conferido numa consulta ao TJRJ em 20/12/2026.
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { analisarNumeroCnj, criarDatajud, CHAVE_PUBLICA } = require('../src/datajud')
const { criarServidor } = require('../src/servidor')
const { montar, CHAVE_API } = require('./ajuda')

const ouvir = s => new Promise(ok => s.listen(0, '127.0.0.1', () => ok(`http://127.0.0.1:${s.address().port}`)))
const fechar = s => new Promise(ok => s.close(ok))

// Monta um número CNJ válido (calcula o dígito verificador).
function cnj(n, ano, j, tr, origem) {
  const dv = String(98n - (BigInt(n + ano + j + tr + origem + '00') % 97n)).padStart(2, '0')
  return `${n}-${dv}.${ano}.${j}.${tr}.${origem}`
}
const TJRJ = '0001234-38.2025.8.19.0001' // número fictício com dígito verificador válido
const TJRJ_DIGITOS = '00012343820258190001'

function fonteTjrj(extra = {}) {
  return {
    id: 'TJRJ_G1_' + TJRJ_DIGITOS, tribunal: 'TJRJ', grau: 'G1', numeroProcesso: TJRJ_DIGITOS,
    dataAjuizamento: '20250620021843', nivelSigilo: 0,
    orgaoJulgador: { codigo: 12345, nome: 'CAPITAL 1 VARA CIVEL', codigoMunicipioIBGE: 3304557 },
    classe: { codigo: 7, nome: 'Procedimento Comum Cível' },
    sistema: { codigo: -1, nome: 'Inválido' }, formato: { codigo: 1, nome: 'Eletrônico' },
    dataHoraUltimaAtualizacao: '2026-11-10T18:41:58.065000Z',
    assuntos: [[{ codigo: 10433, nome: 'Indenização por Dano Moral' }]],
    movimentos: [
      { codigo: 26, nome: 'Distribuição', dataHora: '2025-06-20T02:18:43.000Z', complementosTabelados: [{ codigo: 2, descricao: 'tipo_de_distribuicao_redistribuicao', valor: 2, nome: 'sorteio' }] },
      { codigo: 11010, nome: 'Mero expediente', dataHora: '2025-07-01T10:00:00.000Z' },
    ],
    ...extra,
  }
}

function datajudFalso({ status = 200, atraso = 0 } = {}) {
  const recebidas = []
  const s = http.createServer((req, res) => {
    let corpo = ''
    req.on('data', c => { corpo += c })
    req.on('end', () => {
      recebidas.push({ url: req.url, metodo: req.method, auth: req.headers.authorization, ua: req.headers['user-agent'], corpo: JSON.parse(corpo || '{}') })
      setTimeout(() => {
        if (res.destroyed) return
        res.writeHead(status, { 'content-type': 'application/json' })
        if (status !== 200) return res.end('{}')
        const numero = JSON.parse(corpo).query.match.numeroProcesso
        const hits = numero === TJRJ_DIGITOS
          ? [fonteTjrj(), fonteTjrj({ grau: 'G2', movimentos: [] }), fonteTjrj({ numeroProcesso: '00012343820258190002' })]
          : []
        res.end(JSON.stringify({ took: 5, hits: { total: { value: hits.length }, hits: hits.map(h => ({ _index: 'api_publica_tjrj', _source: h })) } }))
      }, atraso)
    })
  })
  return { s, recebidas }
}

test('número CNJ: dígito verificador, formatação e tribunal pelo próprio número', () => {
  const a = analisarNumeroCnj(TJRJ)
  assert.deepEqual(a, { digitos: TJRJ_DIGITOS, formatado: TJRJ, indice: 'tjrj', tribunal: 'TJRJ' })
  assert.equal(analisarNumeroCnj(TJRJ_DIGITOS).formatado, TJRJ, 'aceita só dígitos')

  // Tribunais com atuação no RJ e casos especiais da numeração.
  assert.equal(analisarNumeroCnj(cnj('0100234', '2024', '5', '01', '0001')).indice, 'trt1')
  assert.equal(analisarNumeroCnj(cnj('5001234', '2023', '4', '02', '5101')).indice, 'trf2')
  assert.equal(analisarNumeroCnj(cnj('0600123', '2024', '6', '19', '0001')).indice, 'tre-rj')
  assert.equal(analisarNumeroCnj(cnj('0700001', '2024', '8', '07', '0001')).indice, 'tjdft')
  assert.equal(analisarNumeroCnj(cnj('0700001', '2024', '6', '07', '0001')).indice, 'tre-dft')
  assert.equal(analisarNumeroCnj(cnj('1000001', '2024', '8', '26', '0100')).indice, 'tjsp')
  assert.equal(analisarNumeroCnj(cnj('0000001', '2024', '5', '00', '0000')).indice, 'tst')
  assert.equal(analisarNumeroCnj(cnj('0000001', '2024', '9', '13', '0001')).indice, 'tjmmg')

  assert.match(analisarNumeroCnj('0001234-39.2025.8.19.0001').erro, /verificador/)
  assert.match(analisarNumeroCnj('123').erro, /20 dígitos/)
  assert.match(analisarNumeroCnj(undefined).erro, /20 dígitos/)
  assert.match(analisarNumeroCnj(cnj('0000001', '2024', '1', '00', '0000')).erro, /não cobre/, 'STF fica de fora')
  assert.match(analisarNumeroCnj(cnj('0000001', '2024', '8', '28', '0001')).erro, /não cobre/, 'UF inexistente')
})

test('DataJud: desativado por padrão; chave pública como padrão', () => {
  assert.equal(criarDatajud({}), null)
  assert.throws(() => criarDatajud({ DATAJUD: 'ativado', DATAJUD_URL: 'http://datajud.exemplo' }), /HTTPS/)
  assert.throws(() => criarDatajud({ DATAJUD: 'ativado', DATAJUD_CHAVE: 'sem-prefixo' }), /APIKey/)
  assert.match(CHAVE_PUBLICA, /^APIKey /)
})

test('DataJud: consulta, conversão e filtro do número exato', async () => {
  const f = datajudFalso()
  const url = await ouvir(f.s)
  try {
    const d = criarDatajud({ DATAJUD: 'ativado', DATAJUD_URL: url })
    const r = await d.consultar(analisarNumeroCnj(TJRJ))
    assert.deepEqual(f.recebidas[0], {
      url: '/api_publica_tjrj/_search', metodo: 'POST', auth: CHAVE_PUBLICA, ua: 'credores-api/1.0',
      corpo: { size: 10, query: { match: { numeroProcesso: TJRJ_DIGITOS } } },
    })
    assert.equal(r.numeroCnj, TJRJ)
    assert.equal(r.encontrado, true)
    assert.equal(r.registros.length, 2, 'G1 e G2; o número parecido fica de fora')
    const g1 = r.registros[0]
    assert.equal(g1.grau, 'G1')
    assert.equal(g1.dataAjuizamento, '2025-06-20')
    assert.equal(g1.sistema, null, '"Inválido" vira null')
    assert.deepEqual(g1.assuntos, [{ codigo: 10433, nome: 'Indenização por Dano Moral' }])
    assert.deepEqual(g1.orgaoJulgador, { codigo: 12345, nome: 'CAPITAL 1 VARA CIVEL', municipioIbge: 3304557 })
    assert.equal(g1.totalMovimentos, 2)
    assert.equal(g1.movimentos[0].nome, 'Mero expediente', 'mais recente primeiro')
    assert.deepEqual(g1.movimentos[1].complementos, ['sorteio'])

    const nada = await d.consultar(analisarNumeroCnj(cnj('0100234', '2024', '5', '01', '0001')))
    assert.equal(f.recebidas[1].url, '/api_publica_trt1/_search')
    assert.deepEqual(nada, { numeroCnj: nada.numeroCnj, tribunal: 'TRT1', encontrado: false, registros: [] })
  } finally { await fechar(f.s) }
})

test('serviço: rota, auditoria, métricas e erros (número inválido, chave trocada, demora, desativado)', async () => {
  const f = datajudFalso()
  const url = await ouvir(f.s)
  const { servico, config } = montar({ env: { DATAJUD: 'ativado', DATAJUD_URL: url } })
  const servidor = criarServidor({ servico, config, log: {} })
  const base = await ouvir(servidor)
  const chamar = caminho => fetch(base + caminho, { headers: { authorization: `Bearer ${CHAVE_API}`, 'x-operador': 'ana@sistema' } })
  try {
    const r = await chamar(`/v1/processos/${TJRJ_DIGITOS}`)
    assert.equal(r.status, 200)
    assert.equal((await r.json()).registros.length, 2)

    const ruim = await chamar('/v1/processos/00012343920258190001')
    assert.equal(ruim.status, 400)
    assert.equal((await ruim.json()).erro.codigo, 'numero_cnj_invalido')
    assert.equal(f.recebidas.length, 1, 'número inválido não chega ao DataJud')

    const auditoria = servico.listarAuditoria('ana@sistema').filter(e => e.acao === 'processo.consultado')
    assert.equal(auditoria.length, 1)
    assert.ok(!JSON.stringify(auditoria).includes(TJRJ) && !JSON.stringify(auditoria).includes(TJRJ_DIGITOS), 'número do processo não fica em claro na auditoria')
    assert.deepEqual({ alvo: /^[0-9a-f]{64}$/.test(auditoria[0].alvo) ? 'hmac' : auditoria[0].alvo, detalhe: auditoria[0].detalhe }, { alvo: 'hmac', detalhe: { tribunal: 'TJRJ', encontrado: true } })
    const m = servico.metricas('ana@sistema').chamadasFornecedor.find(c => c.fonte === 'processo')
    assert.deepEqual({ fornecedor: m.fornecedor, situacao: m.situacao, quantidade: m.quantidade }, { fornecedor: 'datajud', situacao: 'ok', quantidade: 1 })
  } finally { await fechar(servidor); await fechar(f.s) }

  const recusa = datajudFalso({ status: 401 })
  const urlRecusa = await ouvir(recusa.s)
  try {
    const s = montar({ env: { DATAJUD: 'ativado', DATAJUD_URL: urlRecusa } }).servico
    await assert.rejects(s.consultarProcesso('ana', TJRJ), e => e.status === 502 && e.codigo === 'datajud_chave_recusada')
  } finally { await fechar(recusa.s) }

  const ocupado = datajudFalso({ status: 429 })
  const urlOcupado = await ouvir(ocupado.s)
  try {
    const s = montar({ env: { DATAJUD: 'ativado', DATAJUD_URL: urlOcupado } }).servico
    await assert.rejects(s.consultarProcesso('ana', TJRJ), e => e.status === 503 && e.codigo === 'datajud_ocupado')
    assert.equal(ocupado.recebidas.length, 1, 'sem nova tentativa automática')
  } finally { await fechar(ocupado.s) }

  const fora = datajudFalso({ status: 504 })
  const urlFora = await ouvir(fora.s)
  try {
    const s = montar({ env: { DATAJUD: 'ativado', DATAJUD_URL: urlFora } }).servico
    await assert.rejects(s.consultarProcesso('ana', TJRJ), e => e.status === 503 && e.codigo === 'datajud_indisponivel')
  } finally { await fechar(fora.s) }

  const lento = datajudFalso({ atraso: 500 })
  const urlLento = await ouvir(lento.s)
  try {
    const s = montar({ env: { DATAJUD: 'ativado', DATAJUD_URL: urlLento, TEMPO_LIMITE_MS_DATAJUD: '100' } }).servico
    await assert.rejects(s.consultarProcesso('ana', TJRJ), e => e.status === 504 && e.codigo === 'tempo_esgotado')
  } finally { lento.s.closeAllConnections(); await fechar(lento.s) }

  await assert.rejects(montar().servico.consultarProcesso('ana', TJRJ), e => e.status === 503 && e.codigo === 'datajud_desativado')
})
