'use strict'
// Casos achados na revisão de 20/12/2026: corridas com revogação e eliminação,
// custo e resultado parcial em tempo esgotado, rotas e limites.
const test = require('node:test')
const assert = require('node:assert/strict')
const { ErroFonte } = require('../src/fornecedores/contrato')
const { criarServidor } = require('../src/servidor')
const { baixarDeUrlExterna } = require('../src/fornecedores/http')
const { montar, autorizacaoValida, idOp, CHAVE_API, CPF } = require('./ajuda')

function cnj(n, ano, j, tr, origem) {
  const dv = String(98n - (BigInt(n + ano + j + tr + origem + '00') % 97n)).padStart(2, '0')
  return `${n}-${dv}.${ano}.${j}.${tr}.${origem}`
}
const P1 = cnj('5001234', '2025', '8', '19', '0001')
const espera = ms => new Promise(ok => setTimeout(ok, ms))

// DataJud falso com portão: a consulta fica presa até liberar(), para simular
// revogação ou eliminação enquanto a resposta não chega.
function datajudComPortao() {
  let liberar, registros = []
  const dj = {
    nome: 'datajud', chamadas: 0,
    definir: r => { registros = r },
    prender: () => new Promise(ok => { dj.portao = new Promise(l => { liberar = l }); ok() }),
    liberar: () => liberar?.(),
    async consultar(numero) {
      dj.chamadas++
      if (dj.portao) await dj.portao
      return { numeroCnj: numero.formatado, tribunal: numero.tribunal, encontrado: registros.length > 0, registros }
    },
  }
  return dj
}
const reg = (grau, ...movs) => ({ grau, classe: { nome: 'Procedimento Comum' }, orgaoJulgador: { nome: '1ª Vara' }, dataAjuizamento: '2025-01-10', atualizadoEm: null, totalMovimentos: movs.length, movimentos: movs.map(([data, nome, codigo = 1]) => ({ data, nome, codigo })) })

test('tempo esgotado: o fornecedor tem uma folga para entregar o parcial e o custo já cobrado', async () => {
  const lento = {
    nome: 'lento',
    consultar: ({ signal }) => new Promise(ok => signal.addEventListener('abort', () =>
      ok({ dados: { completo: false, processos: [{ numeroCnj: P1, polo: 'Réu' }], cobertura: [{ tribunal: 'TRF2', meio: 'cpf', situacao: 'falha', erro: 'tempo_esgotado' }] }, custoCentavos: 52 }))),
  }
  const surdo = { nome: 'surdo', consultar: () => new Promise(() => {}) }
  const invalido = { nome: 'invalido', consultar: async () => ({ dados: { errado: true }, custoCentavos: 50 }) }
  const { servico, db } = montar({ fornecedores: { judicial: lento, financeiro: surdo, cadastro: invalido } })
  const aut = servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['cadastro', 'financeiro', 'judicial'] })
  assert.equal(a.fontes.judicial.situacao, 'ok', 'resultado parcial aproveitado depois do aviso')
  assert.equal(a.fontes.judicial.custoCentavos, 52)
  assert.equal(a.fontes.judicial.dados.processos.length, 1)
  assert.equal(a.fontes.financeiro.erro, 'tempo_esgotado', 'quem ignora o aviso é dado por perdido depois da folga')
  assert.equal(a.fontes.cadastro.erro, 'resposta_invalida')
  assert.equal(a.fontes.cadastro.custoCentavos, 50, 'custo informado não se perde quando a resposta é recusada')
  const custos = db.prepare("select fonte, custo_centavos c from chamadas_fornecedor order by fonte").all().map(l => `${l.fonte}:${l.c}`)
  assert.deepEqual(custos, ['cadastro:50', 'financeiro:null', 'judicial:52'])
})

test('análise em curso: revogação ou eliminação durante a consulta descarta o resultado', async () => {
  for (const acao of ['revogar', 'eliminar']) {
    let soltar
    const preso = { nome: 'preso', consultar: () => new Promise(ok => { soltar = () => ok({ dados: { completo: true, processos: [{ numeroCnj: P1, polo: 'Réu' }] } }) }) }
    const { servico, db } = montar({ env: { TEMPO_LIMITE_MS: '5000' }, fornecedores: { judicial: preso } })
    const aut = servico.registrarAutorizacao('op1', autorizacaoValida())
    const execucao = servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
    await espera(20)
    if (acao === 'revogar') servico.revogarAutorizacao('admin', aut.id, { eliminarAnalises: false })
    else servico.eliminarTitular('admin', { cpf: CPF })
    soltar()
    await assert.rejects(execucao, e => e.codigo === 'analise_descartada' && e.status === 409)
    assert.equal(db.prepare('select count(*) n from analises').get().n, 0, `${acao}: nada fica gravado`)
    assert.equal(db.prepare("select count(*) n from auditoria where acao = 'analise.executada'").get().n, 0)
    assert.equal(db.prepare("select count(*) n from auditoria where acao = 'analise.descartada'").get().n, 1)
  }
})

test('monitoramento: revogação ou eliminação durante a verificação não grava nada nem derruba o ciclo', async () => {
  for (const acao of ['revogar', 'eliminar']) {
    const dj = datajudComPortao()
    const { servico, db, avancarDias } = montar({ datajud: dj, fornecedores: {} })
    const aut = servico.registrarAutorizacao('op1', autorizacaoValida())
    servico.incluirMonitoramento('op1', aut.id, { numeros: [P1] })
    dj.definir([reg('G1', ['2025-01-10T10:00:00.000Z', 'Distribuição'])])
    await servico.verificarMonitoramento('sistema')
    avancarDias(8)
    dj.definir([reg('G1', ['2026-12-01T10:00:00.000Z', 'Sentença'], ['2025-01-10T10:00:00.000Z', 'Distribuição'])])
    await dj.prender()
    const ciclo = servico.verificarMonitoramento('sistema')
    await espera(20)
    if (acao === 'revogar') servico.revogarAutorizacao('admin', aut.id, { eliminarAnalises: false })
    else servico.eliminarTitular('admin', { cpf: CPF })
    dj.liberar()
    const v = await ciclo
    assert.equal(v.comNovidade, 0, acao)
    assert.equal(v.verificados, 0, acao)
    assert.equal(db.prepare('select count(*) n from monitoramento_eventos').get().n, 0, `${acao}: nenhuma novidade gravada depois`)
  }
})

test('monitoramento: andamento retroativo ou de outro grau conta como novidade; reativação recomeça', async () => {
  const dj = datajudComPortao()
  const { servico, avancarDias } = montar({ datajud: dj, fornecedores: {} })
  const aut = servico.registrarAutorizacao('op1', autorizacaoValida())
  const [m] = servico.incluirMonitoramento('op1', aut.id, { numeros: [P1] }).incluidos
  dj.definir([reg('G1', ['2026-12-10T10:00:00.000Z', 'Conclusão'])])
  await servico.verificarMonitoramento('sistema')
  // Aparece o 2º grau com acórdão datado de ANTES do último andamento conhecido.
  dj.definir([reg('G1', ['2026-12-10T10:00:00.000Z', 'Conclusão']), reg('G2', ['2026-12-05T10:00:00.000Z', 'Acórdão'])])
  avancarDias(8)
  const v = await servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 1)
  const d = servico.obterMonitorado('op1', m.id)
  assert.deepEqual(d.novidades[0].movimentos.map(x => `${x.grau}:${x.nome}`), ['G2:Acórdão'])
  assert.equal(d.totalMovimentos, 2)
  assert.equal(d.estado.chaves, undefined, 'a lista interna de andamentos conhecidos não sai na resposta')

  servico.encerrarMonitorado('op1', m.id)
  const r = servico.incluirMonitoramento('op2', aut.id, { numeros: [P1] })
  assert.equal(r.incluidos[0].id, m.id)
  assert.equal(r.incluidos[0].criadoPor, 'op2', 'quem reativou fica registrado')
  assert.equal(r.incluidos[0].verificadoEm, null)
  const depois = servico.obterMonitorado('op1', m.id)
  assert.equal(depois.estado, null)
  assert.equal(depois.novidades.length, 0, 'reativado recomeça da linha de base')
})

test('expurgo encerra acompanhamento de autorização vencida mesmo sem o ciclo do DataJud; andamentos exigem autorização vigente', async () => {
  const dj = datajudComPortao()
  dj.definir([reg('G1', ['2025-01-10T10:00:00.000Z', 'Distribuição'])])
  const judicial = { nome: 'j', consultar: async () => ({ dados: { completo: true, processos: [{ numeroCnj: P1, polo: 'Réu', identificadoPor: 'cpf' }] } }) }
  const { servico, db, avancarDias } = montar({ datajud: dj, fornecedores: { judicial }, env: { RETENCAO_ANALISE_DIAS: '200' } })
  const aut = servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await servico.aguardarSegundoPlano()
  servico.incluirMonitoramento('op1', aut.id, { numeros: [P1] })

  avancarDias(100) // autorização (90 dias) venceu; análise (200 dias) ainda existe
  const chamadas = dj.chamadas
  assert.throws(() => servico.atualizarAndamentos('op1', a.id), e => e.codigo === 'autorizacao_nao_permite' && e.status === 403)
  assert.equal(dj.chamadas, chamadas, 'nenhuma consulta nova sobre o titular')
  servico.expurgar()
  const linha = db.prepare('select situacao, motivo_encerramento m from monitorados').get()
  assert.deepEqual({ ...linha }, { situacao: 'encerrado', m: 'autorizacao_vencida' })
  avancarDias(201)
  assert.equal(servico.expurgar().monitorados, 1)
})

test('entrada: tipo do termo não aceita chave herdada; filtros e limite diário de análises', async () => {
  const { servico } = montar({ env: { MAX_ANALISES_POR_AUTORIZACAO_DIA: '2' } })
  for (const tipo of ['constructor', 'toString', 'valueOf', '__proto__']) {
    assert.throws(() => servico.registrarAutorizacao('op1', autorizacaoValida({ termo: { tipo, base64: Buffer.from('<html>').toString('base64') } })), e => e.codigo === 'termo_invalido', tipo)
  }
  assert.throws(() => servico.listarAnalises('op1', { autorizacaoId: '529.982.247-25 Marina' }), e => e.status === 400)
  assert.throws(() => servico.listarAnalises('op1', { revisao: 'x' }), e => e.status === 400)
  assert.throws(() => servico.listarMonitoramento('op1', { autorizacaoId: 'Marina Exemplo' }), e => e.status === 400)

  const aut = servico.registrarAutorizacao('op1', autorizacaoValida())
  const pedir = () => servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['cadastro'] })
  await pedir(); await pedir()
  await assert.rejects(pedir(), e => e.codigo === 'limite_de_analises' && e.status === 429)
  // Revisor igual ao executor, mesmo trocando a caixa do nome.
  const a = servico.listarAnalises('op1', { autorizacaoId: aut.id })[0]
  assert.throws(() => servico.revisarAnalise('OP1', a.id, { decisao: 'conferida', nota: 'ok' }), e => e.codigo === 'revisor_igual_executor')
})

test('HTTP: rota literal antes da parametrizada, POST sem corpo, número com pontos, operador reservado, log sem número', async () => {
  const dj = datajudComPortao()
  const { servico, config } = montar({ datajud: dj, fornecedores: {} })
  const linhas = []
  const s = criarServidor({ servico, config, log: { info: l => linhas.push(l) } })
  await new Promise(ok => s.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${s.address().port}`
  const h = { authorization: `Bearer ${CHAVE_API}`, 'x-operador': 'op1' }
  try {
    let r = await fetch(`${base}/v1/monitoramento/verificacao`, { headers: h })
    assert.equal(r.status, 405)
    assert.equal(r.headers.get('allow'), 'POST')
    r = await fetch(`${base}/v1/monitoramento/verificacao`, { method: 'POST', headers: h })
    assert.equal(r.status, 200, 'POST sem corpo e sem Content-Type')
    r = await fetch(`${base}/v1/manutencao/expurgo`, { method: 'POST', headers: h })
    assert.equal(r.status, 200)
    r = await fetch(`${base}/v1/analises`, { method: 'POST', headers: { ...h, 'content-type': 'text/plain' }, body: '{}' })
    assert.equal(r.status, 415, 'com corpo, o tipo continua obrigatório')
    r = await fetch(`${base}/v1/processos/${P1}`, { headers: h })
    assert.equal(r.status, 200, 'aceita o número com pontos, como a própria API devolve')
    r = await fetch(`${base}/v1/fontes`, { headers: { ...h, 'x-operador': 'Sistema' } })
    assert.equal(r.status, 400, '"sistema" é reservado às rotinas automáticas')
    await espera(20)
    assert.ok(linhas.some(l => l.includes('/v1/processos/…')) && !linhas.some(l => l.includes(P1)), 'log sem o número do processo')
  } finally { await new Promise(ok => s.close(ok)) }
})

test('comprovante: link vindo da resposta não alcança a própria máquina nem rede interna', async () => {
  const { ipInterno } = require('../src/fornecedores/http')
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '198.18.0.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1']) assert.ok(ipInterno(ip), ip)
  for (const ip of ['8.8.8.8', '172.32.0.1', '100.63.0.1', '2606:4700::1111']) assert.ok(!ipInterno(ip), ip)
  for (const url of ['https://intranet/a', 'https://servidor.lan/a', 'https://router.home.arpa/a', 'https://2130706433/a', 'https://localhost./a', 'https://0x7f.1/a', 'http://exemplo.com/a.pdf', 'https://127.0.0.1/a.pdf', 'https://localhost/a.pdf', 'https://10.0.0.5/a', 'https://192.168.1.1/a', 'https://[::1]/a', 'https://servico.internal/a', 'file:///etc/passwd']) {
    await assert.rejects(baixarDeUrlExterna(url, {}, 1000), e => e instanceof ErroFonte && e.codigo === 'documento_invalido', url)
  }
})

test('situação estimada: empate de data entre baixa e reabertura, e processo sem andamento codificado', () => {
  const { situacaoEstimada } = require('../src/datajud')
  const m = (codigo, data = '2026-01-01T00:00:00.000Z') => ({ codigo, data })
  assert.equal(situacaoEstimada([{ grau: 'G1', movimentos: [m(22), m(849)] }]), 'ativo', 'no empate prevalece a reabertura')
  assert.equal(situacaoEstimada([{ grau: 'G1', movimentos: [m(849), m(22)] }]), 'ativo')
  assert.equal(situacaoEstimada([{ grau: 'G1', movimentos: [m(22, '2026-02-01T00:00:00.000Z'), m(849)] }]), 'encerrado')
  assert.equal(situacaoEstimada([{ grau: 'G1', movimentos: [{ codigo: null, nome: 'Arquivado Definitivamente' }] }]), 'indefinida')
  assert.equal(situacaoEstimada([{ grau: 'G1', movimentos: [] }]), 'indefinida')
})

test('monitoramento: estado de versão antiga vira linha de base; resposta vazia passageira não gera novidade falsa', async () => {
  const dj = datajudComPortao()
  const { servico, db, config, avancarDias } = montar({ datajud: dj, fornecedores: {} })
  const { cifrarJson } = require('../src/cripto')
  const aut = servico.registrarAutorizacao('op1', autorizacaoValida())
  const [mon] = servico.incluirMonitoramento('op1', aut.id, { numeros: [P1] }).incluidos
  const cheio = [reg('G1', ['2026-12-01T10:00:00.000Z', 'Sentença'], ['2025-01-10T10:00:00.000Z', 'Distribuição'])]
  dj.definir(cheio)
  // Estado como a versão anterior gravava: sem a lista de andamentos conhecidos.
  db.prepare('update monitorados set estado = ?, verificado_em = 1 where id = ?').run(cifrarJson(config.chaveCifra, { encontrado: true, registros: [] }, `monitorado:${mon.id}:estado`), mon.id)
  let v = await servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 0, 'formato antigo: regrava a linha de base')
  dj.definir([]) // DataJud devolve o processo vazio numa verificação...
  avancarDias(8); v = await servico.verificarMonitoramento('sistema')
  dj.definir(cheio) // ...e volta ao normal na seguinte
  avancarDias(8); v = await servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 0, 'andamentos já conhecidos não reaparecem como novos')
  assert.equal(db.prepare("select count(*) n from auditoria where acao = 'monitoramento.encerrado'").get().n, 0)
})

test('identidade: CPF do titular no texto, CPF mascarado, CPF de outra pessoa junto do nome', () => {
  const { sinaisNoTexto } = require('../src/identidade')
  const cpf = '52998224725', nomes = ['Marina Exemplo da Silva']
  const s = t => sinaisNoTexto([t], cpf, nomes)
  assert.deepEqual(s('AUTOR: MARINA EXEMPLO DA SILVA, CPF: 529.982.247-25 RÉU: BANCO'), { cpfNoTexto: 'completo', outroCpfJuntoAoNome: false })
  assert.deepEqual(s('Marina Exemplo da Silva (CPF 52998224725)'), { cpfNoTexto: 'completo', outroCpfJuntoAoNome: false })
  assert.deepEqual(s('MARINA EXEMPLO DA SILVA - CPF: ***.982.247-**'), { cpfNoTexto: 'parcial', outroCpfJuntoAoNome: false })
  assert.deepEqual(s('MARINA EXEMPLO DA SILVA - CPF: XXX.982.247-25'), { cpfNoTexto: 'parcial', outroCpfJuntoAoNome: false })
  assert.deepEqual(s('RÉU: MARINA  EXEMPLO DA SILVA, CPF 111.444.777-35, residente'), { cpfNoTexto: null, outroCpfJuntoAoNome: true })
  assert.deepEqual(s('MARINA EXEMPLO DA SILVA - CPF: ***.444.777-**'), { cpfNoTexto: null, outroCpfJuntoAoNome: true })
  // CPF de outra parte, longe do nome ou antes dele, não conta contra.
  assert.deepEqual(s('RÉU: JOSÉ OUTRO, CPF 111.444.777-35. AUTOR: MARINA EXEMPLO DA SILVA'), { cpfNoTexto: null, outroCpfJuntoAoNome: false })
  assert.deepEqual(s('MARINA EXEMPLO DA SILVA ' + 'x'.repeat(150) + ' CPF 111.444.777-35'), { cpfNoTexto: null, outroCpfJuntoAoNome: false })
  // Números que não são CPF: processo, protocolo com dígito errado, telefone.
  assert.deepEqual(s('MARINA EXEMPLO DA SILVA proc 0001234-38.2025.8.19.0001 prot 12345678900 tel 21 99999-9999'), { cpfNoTexto: null, outroCpfJuntoAoNome: false })
  // CPF que vem depois do nome mas é de outra pessoa: outra parte, advogado, nome maior que contém o do titular.
  for (const t of ['EXEQUENTE: MARINA EXEMPLO DA SILVA EXECUTADO: JOSE OUTRO, CPF 111.444.777-35', 'MARINA EXEMPLO DA SILVA, por seu advogado (CPF 111.444.777-35)',
    'MARINA EXEMPLO DA SILVA FILHO, CPF 111.444.777-35', 'ANA MARINA EXEMPLO DA SILVA, CPF 111.444.777-35', 'MARINA EXEMPLO DA SILVA tel 11144477735']) {
    assert.deepEqual(s(t), { cpfNoTexto: null, outroCpfJuntoAoNome: false }, t)
  }
  // Partícula omitida no texto e qualificação por extenso ainda ligam o CPF ao nome.
  assert.equal(s('RÉ: MARINA EXEMPLO SILVA, inscrita no CPF sob o nº 111.444.777-35').outroCpfJuntoAoNome, true)
  // Formatos do CPF do titular: separadores e máscaras variadas.
  for (const t of ['CPF n.529.982.247-25', 'CPF-529 982 247 25', '529.982.247/25', '529.982.247 - 25']) assert.equal(s(t).cpfNoTexto, 'completo', t)
  for (const t of ['CPF 529.***.***-25', 'CPF ###.982.247-##']) assert.equal(s(t).cpfNoTexto, 'parcial', t)
  assert.equal(s('proc 0001234-38.2025.8.19.0001 CNPJ 12.345.678/0001-95 RG 12.345.678-9').cpfNoTexto, null)
  // Os dois no mesmo processo: o CPF completo do titular prevalece.
  assert.deepEqual(s('MARINA EXEMPLO DA SILVA CPF 111.444.777-35 e MARINA EXEMPLO DA SILVA CPF 529.982.247-25'), { cpfNoTexto: 'completo', outroCpfJuntoAoNome: false })
})

test('identidade: advogado em comum só conta com processo confirmado e parte contrária diferente', () => {
  const { avaliarIdentidades } = require('../src/identidade')
  const adv = { nome: 'DR. EXEMPLO', oab: 'RJ12345' }, advBanco = { nome: 'DRA. BANCO', oab: 'SP999' }
  const titular = { nome: 'MARINA EXEMPLO', polo: 'Autor' }
  const processos = [{ numeroCnj: '1', identificadoPor: 'cpf' }, { numeroCnj: '2', identificadoPor: 'nome' }, { numeroCnj: '3', identificadoPor: 'nome' }, { numeroCnj: '4', identificadoPor: 'nome' }]
  const r = avaliarIdentidades(processos, {
    1: { partes: [titular, { nome: 'BANCO UM S A', polo: 'Réu' }], advogados: [adv, advBanco] },
    2: { partes: [titular, { nome: 'LOJA DOIS LTDA', polo: 'Réu' }], advogados: [adv] },
    3: { partes: [titular, { nome: 'Banco Um S.A.', polo: 'Réu' }], advogados: [advBanco] }, // mesmo banco: o advogado pode ser dele
    4: { partes: [titular], advogados: [adv] }, // sem parte contrária conhecida: não dá para saber de quem é o advogado
  }, {}, ['Marina Exemplo'])
  assert.equal(r[1].conclusao, 'confirmado')
  assert.equal(r[2].conclusao, 'provavel')
  assert.deepEqual(r[2].advogadoEmComum, { nome: 'DR. EXEMPLO', oab: 'RJ12345', com: '1' })
  assert.equal(r[3].conclusao, 'sem_sinal')
  assert.equal(r[4].conclusao, 'sem_sinal')
  // Entre dois processos não confirmados, advogado em comum não diz que são do titular.
  const so = avaliarIdentidades(processos.slice(1, 3), { 2: { partes: [titular], advogados: [adv] }, 3: { partes: [titular], advogados: [adv] } }, {}, ['Marina Exemplo'])
  assert.deepEqual([so[2].conclusao, so[3].conclusao], ['sem_sinal', 'sem_sinal'])
  assert.equal(avaliarIdentidades(processos.slice(1, 2), {}, { 2: { decisao: 'titular' } })[2].conclusao, 'confirmado')
})

test('texto de publicação: limpeza linear, entidades uma vez só, sem marcação nem controles; CPF de terceiro ocultado', () => {
  const { limparTexto } = require('../src/djen')
  const { ocultarCpfsDeTerceiros } = require('../src/identidade')
  assert.equal(limparTexto('<p>SENTEN&Ccedil;A</p> r&eacute;u &#xE9; &amp;lt;b&amp;gt; art. 5&ordm; <style>p{color:red}</style><script>alert(1)</script> valor < 1000 e prazo > 5 dias &#99999999; &lt;img src=x&gt; \u202e\u0007 fim'),
    'SENTENÇA\nréu é &lt;b&gt; art. 5º valor < 1000 e prazo > 5 dias &#99999999; ‹img src=x> fim')
  const inicio = Date.now()
  for (const hostil of ['<'.repeat(200000), '\r'.repeat(200000), ' '.repeat(200000) + 'x', '<script>'.repeat(30000)]) limparTexto(hostil)
  assert.ok(Date.now() - inicio < 2000, 'entrada malformada não trava o servidor')
  assert.equal(ocultarCpfsDeTerceiros('AUTOR CPF 529.982.247-25 RÉU CPF 111.444.777-35 proc 0001234-38.2025.8.19.0001', '52998224725'),
    'AUTOR CPF 529.982.247-25 RÉU CPF [CPF omitido] proc 0001234-38.2025.8.19.0001')
})

test('identidade (rodada 2): contextos em que o CPF depois do nome é de outra pessoa; número sem marca não confirma', () => {
  const { sinaisNoTexto, ocultarCpfsDeTerceiros } = require('../src/identidade')
  const { limparTexto } = require('../src/djen')
  const cpf = '52998224725'
  const s = t => sinaisNoTexto([t], cpf, ['Marina Exemplo'])
  for (const t of ['JOAO SOUZA, filho de MARINA EXEMPLO, CPF 111.444.777-35', 'CARLOS LIMA, curador de MARINA EXEMPLO, CPF 111.444.777-35', 'MARINA EXEMPLO. CPF 111.444.777-35 do executado',
    'ANA\nMARINA EXEMPLO, CPF 111.444.777-35', 'ANA-MARINA EXEMPLO, CPF 111.444.777-35', 'MARINA EXEMPLO DO O, CPF 111.444.777-35', 'MARINA EXEMPLO e outro, CPF 111.444.777-35']) {
    assert.equal(s(t).outroCpfJuntoAoNome, false, t)
  }
  for (const t of ['RÉ: MARINA EXEMPLO, CPF 111.444.777-35', 'em face de MARINA EXEMPLO (CPF/MF nº 111.444.777-35)', 'a executada MARINA EXEMPLO, portadora do CPF 111.444.777-35', 'MARINA EXEMPLO - CPF: 111.444.777-35']) {
    assert.equal(s(t).outroCpfJuntoAoNome, true, t)
  }
  // Onze dígitos iguais ao CPF do titular, mas sem pontuação nem "CPF" antes: pode ser protocolo ou conta.
  for (const t of ['protocolo 52998224725', 'conta 529 982 247 25']) assert.equal(s(t).cpfNoTexto, null, t)
  assert.equal(s('CPF 52998224725').cpfNoTexto, 'completo')
  // CPF de terceiro é ocultado em qualquer formato pontuado.
  assert.equal(ocultarCpfsDeTerceiros('a 111.444.777/35 b 111.444.777 - 35 c 111.444.777-35 d CPF 11144477735 e 529.982.247-25 f tel 11144477735', cpf),
    'a [CPF omitido] b [CPF omitido] c [CPF omitido] d CPF [CPF omitido] e 529.982.247-25 f tel 11144477735')
  // <script sem fechamento não apaga o resto do texto.
  assert.equal(limparTexto('Antes <script nunca fecha. AUTOR: MARINA, CPF 529.982.247-25'), 'Antes nunca fecha. AUTOR: MARINA, CPF 529.982.247-25')
  // Muitas ocorrências do nome e de CPFs: tempo linear.
  const inicio = Date.now()
  s(('***.444.777-** ' + 'A MARINA EXEMPLO '.repeat(3)).repeat(4000))
  assert.ok(Date.now() - inicio < 1500)
})

test('identidade (rodada 3): qualificações comuns em decisões; formatos de CPF de terceiro que precisam ser ocultados', () => {
  const { sinaisNoTexto, ocultarCpfsDeTerceiros } = require('../src/identidade')
  const cpf = '52998224725'
  const em = (c, t) => t.replace('#', c)
  const trechos = ['EXECUTADO: MARINA EXEMPLO - CPF: #', 'Cite-se a executada MARINA EXEMPLO, CPF nº #, no endereço', 'MARINA EXEMPLO, inscrita no CPF/MF sob o n.º #, ajuizou', 'proposta em face de MARINA EXEMPLO (CPF #)',
    'movida por BANCO UM S.A. em desfavor de MARINA EXEMPLO, CPF #', 'Intime-se MARINA EXEMPLO, CPF #, para pagar', 'RÉU: MARINA EXEMPLO CPF/CNPJ: #', 'MARINA EXEMPLO, inscrito(a) no CPF sob o nº #, fica intimado(a)',
    'MARINA EXEMPLO, C.P.F. nº #', 'o devedor MARINA EXEMPLO, já qualificado nos autos, CPF #, deixou', 'Parte: MARINA EXEMPLO\nCPF: #', 'MARINA EXEMPLO, portadora do CPF de nº #', 'expeça-se mandado de penhora de bens de MARINA EXEMPLO (CPF #)']
  for (const t of trechos) {
    for (const [meu, outro] of [['529.982.247-25', '111.444.777-35'], ['52998224725', '11144477735'], ['529.982.247–25', '111.444.777–35']]) {
      assert.equal(sinaisNoTexto([em(meu, t)], cpf, ['Marina Exemplo']).cpfNoTexto, 'completo', em(meu, t))
      assert.equal(sinaisNoTexto([em(outro, t)], cpf, ['Marina Exemplo']).outroCpfJuntoAoNome, true, em(outro, t))
    }
  }
  // O CPF não é da pessoa com o nome do titular: nenhum indício.
  for (const t of ['MARINA EXEMPLO e JOAO TERCEIRO, CPF 111.444.777-35', 'ANA MARINA EXEMPLO, CPF 111.444.777-35', 'MARINA EXEMPLO DA SILVA, CPF 111.444.777-35', 'Nome: MARINA EXEMPLO. CPF: 111.444.777-35.',
    'MARINA EXEMPLO, representada por sua advogada Dra. FULANA DE TAL, CPF 111.444.777-35', 'MARINA EXEMPLO x BANCO UM S.A., CNPJ 12.345.678/0001-90', 'MARINA EXEMPLO, telefone 21 99999-8888, protocolo 11144477735']) {
    assert.equal(sinaisNoTexto([t], cpf, ['Marina Exemplo']).outroCpfJuntoAoNome, false, t)
  }
  for (const t of ['CPF nº 11144477735', 'CPF/MF 11144477735', 'inscrito no CPF sob o nº 11144477735', 'CPF do executado: 11144477735', '111.444.777–35', '111. 444. 777-35', '111,444,777-35', '111.444.777.35', '111-444-777-35']) {
    assert.ok(ocultarCpfsDeTerceiros(t, cpf).endsWith('[CPF omitido]'), t)
  }
  assert.equal(ocultarCpfsDeTerceiros('529.982.247-25/111.444.777-35', cpf), '529.982.247-25/[CPF omitido]')
  // O que não é CPF fica como está.
  for (const t of ['proc 0001234-38.2025.8.19.0001', 'CNPJ 12.345.678/0001-90', 'R$ 111.444.777,35', 'R$ 1.111.444.777,35', 'tel 21 99999-8888', 'protocolo 11144477735', '50011115220258190001', 'CPF 529.982.247-25']) {
    assert.equal(ocultarCpfsDeTerceiros(t, cpf), t)
  }
})

test('identidade (rodada 4): formatos que escapavam da ocultação e números que não são CPF', () => {
  const { sinaisNoTexto, ocultarCpfsDeTerceiros } = require('../src/identidade')
  const TIT = '52998224725', NOMES = ['Marina Exemplo']
  const oculta = t => ocultarCpfsDeTerceiros(t, TIT)
  // CPF de terceiro que precisa sair do texto guardado.
  for (const t of [
    'Réu: JOÃO TERCEIRO, CPF 111.444.777\u201135, residente em Niterói.',
    'Executados: JOÃO TERCEIRO e outro. CPFs: 11144477735 e 52998224725.',
    'JOÃO TERCEIRO, inscrito no Cadastro de Pessoas Físicas (CPF) do Ministério da Fazenda sob o número 11144477735.',
    'Cite-se JOÃO TERCEIRO, CPF 111.444.777-\n35, no endereço indicado.',
    'terceiro interessado CPF 111 . 444 . 777 - 35.',
  ]) assert.ok(oculta(t).includes('[CPF omitido]') && !/111\D{0,3}444\D{0,3}777\D{0,3}35/.test(oculta(t)), t)
  // O do titular não é ocultado e confirma, nesses mesmos formatos.
  assert.ok(oculta('CPFs: 11144477735 e 52998224725.').includes('52998224725'))
  assert.equal(sinaisNoTexto(['Executados: JOÃO TERCEIRO e outro. CPFs: 11144477735 e 52998224725.'], TIT, NOMES).cpfNoTexto, 'completo')
  assert.equal(sinaisNoTexto(['Parte ré MARINA EXEMPLO, CPF 529.982.247\u201125.'], TIT, NOMES).cpfNoTexto, 'completo')
  // Valores, protocolos e telefones com dígitos que passariam na conferência de CPF: ficam como estão e não viram sinal.
  for (const t of [
    'garantia em US$ 111,444,777.35 (dólares)',
    'executada MARINA EXEMPLO - valor bloqueado 111444777.35 - protocolo 20240001234567',
    'o documento de ID 111444777 – 35 páginas – foi juntado por MARINA EXEMPLO',
    'Tabela de cálculo: principal 111.444 777.35 juros 12.345,67',
    'Nome: MARINA EXEMPLO CPF: Telefone: 11144477735 E-mail: não informado',
    'Executada: MARINA EXEMPLO. CPF não informado nos autos. Telefone celular: 11144477735.',
    'MARINA EXEMPLO 111444777.35',
    'MARINA EXEMPLO ***123456**',
  ]) {
    assert.equal(oculta(t), t, t)
    assert.deepEqual(sinaisNoTexto([t], TIT, NOMES), { cpfNoTexto: null, outroCpfJuntoAoNome: false }, t)
  }
  // Os onze dígitos do titular em forma de valor ou de identificador não confirmam.
  for (const t of ['saldo 529982247.25', 'ID 529982247 - 25']) assert.equal(sinaisNoTexto([t], TIT, NOMES).cpfNoTexto, null, t)
})

test('identidade (rodada 6): listas de CPFs, rótulos por extenso, ponto faltando e CPF/ME', () => {
  const { sinaisNoTexto, ocultarCpfsDeTerceiros } = require('../src/identidade')
  const TIT = '52998224725', NOMES = ['Marina Exemplo']
  const s = t => sinaisNoTexto([t], TIT, NOMES), oculta = t => ocultarCpfsDeTerceiros(t, TIT)
  // Listas: todos os itens herdam o rótulo; o de terceiro sai, o do titular confirma.
  for (const t of ['CPFs 11144477735 / 52998224725 / 12345678909', 'CPFs: 11144477735 (João), 12345678909 (José) e 52998224725 (Marina)', 'CPFs 111.444.777/35 e 52998224725', 'CPFs 111 444 777 35, 52998224725']) {
    assert.equal(s(t).cpfNoTexto, 'completo', t)
    assert.ok(!/111\D{0,3}444\D{0,3}777\D{0,3}35/.test(oculta(t)) && !oculta(t).includes('12345678909') && oculta(t).includes('52998224725'), oculta(t))
  }
  const longa = `CPFs: ${Array.from({ length: 11 }, () => '11144477735').join(', ')} e 52998224725`
  assert.ok(!oculta(longa).includes('11144477735') && s(longa).cpfNoTexto === 'completo')
  // Rótulos e formas que antes não eram reconhecidos.
  for (const t of ['inscrita no Cadastro de Pessoas Físicas sob o nº 52998224725', 'CPF do titular da conta: 52998224725', 'CPF 529.982247-25', 'CPFnº 52998224725', 'CPF nº 529.982.247\u00ad-25', 'CIC 52998224725']) assert.equal(s(t).cpfNoTexto, 'completo', t)
  // "CPF/ME" liga o CPF ao nome, como "CPF/MF".
  assert.equal(s('MARINA EXEMPLO, inscrita no CPF/ME sob o nº 111.444.777-35').outroCpfJuntoAoNome, true)
  // O que não é CPF continua fora.
  for (const t of ['conta corrente nº 52998224725', 'CPF não informado. Telefone: 52998224725', 'Tabela: principal 529.982 247.25']) assert.equal(s(t).cpfNoTexto, null, t)
  const inicio = Date.now()
  oculta(`CPFs: ${'11144477735, '.repeat(15000)}`); s('CPF '.repeat(50000))
  assert.ok(Date.now() - inicio < 3000, `levou ${Date.now() - inicio} ms`)
})

test('identidade (rodada 7): lista com barras não torna a busca do rótulo exponencial; conta depois de ponto não é CPF', () => {
  const { sinaisNoTexto, ocultarCpfsDeTerceiros } = require('../src/identidade')
  const TIT = '52998224725', NOMES = ['Marina Exemplo']
  const inicio = Date.now()
  const barras = n => Array.from({ length: n }, (_, i) => String(10 + (i % 80))).join('/')
  for (const t of [`CPF 111.444.777-35, ${barras(230)} e telefone 21999998888`, `JOAO TERCEIRO, CPF ${Array(340).fill('1').join('/')} protocolo 11144477735.`, `CPF ${'1 '.repeat(340)}11144477735`, `CPFs: ${'111.444.777-35 (a) / '.repeat(30)}11144477735`]) {
    sinaisNoTexto([t], TIT, NOMES); ocultarCpfsDeTerceiros(t, TIT)
  }
  assert.ok(Date.now() - inicio < 1500, `levou ${Date.now() - inicio} ms`)
  assert.equal(sinaisNoTexto(['CPF não cadastrado. Conta 52998224725'], TIT, NOMES).cpfNoTexto, null)
  assert.equal(sinaisNoTexto(['CPF do titular da conta: 52998224725'], TIT, NOMES).cpfNoTexto, 'completo')
  assert.equal(sinaisNoTexto(['CPFN 52998224725'], TIT, NOMES).cpfNoTexto, null)
  assert.ok(ocultarCpfsDeTerceiros('CPF: 111.444.777-35, 21 99999-8888 e 39053344705', TIT).includes('39053344705'), 'telefone no meio quebra a lista')
})
