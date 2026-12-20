'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { montar, autorizacaoValida, idOp, hoje, CPF, CPF_OUTRO } = require('./ajuda')
const { pdfSimples } = require('../src/fornecedores/simulado')

const TODAS = ['cadastro', 'criminal', 'financeiro', 'judicial']

test('fluxo completo: autorização, análise, documento da certidão e revisão por outra pessoa', async () => {
  const { servico } = montar()
  const aut = servico.registrarAutorizacao('ana', autorizacaoValida())
  assert.equal(aut.situacao, 'valida')
  assert.equal(aut.titular.cpfMascarado, '***.982.247-**')

  const a = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: TODAS, idOperacao: idOp() })
  assert.equal(a.situacao, 'concluida')
  assert.equal(a.resumo.financeiro.totalCentavos, 173149)
  assert.equal(a.resumo.judicial.autor.length, 1)
  assert.equal(a.resumo.judicial.reu.length, 1)
  assert.equal(a.revisao.situacao, 'pendente')
  assert.equal(a.demonstracao, true)

  const [doc] = a.fontes.criminal.documentos
  assert.equal(doc.tipo, 'application/pdf')
  const baixado = servico.obterDocumento('ana', a.id, doc.id)
  assert.equal(baixado.conteudo.subarray(0, 5).toString(), '%PDF-')
  assert.equal(baixado.sha256, doc.sha256)

  assert.throws(() => servico.revisarAnalise('ana', a.id, { decisao: 'conferida', nota: 'ok' }), /não pode revisá-la/)
  const revisada = servico.revisarAnalise('bruno', a.id, { decisao: 'contestada', nota: 'Processo 2 é de homônimo' })
  assert.equal(revisada.revisao.situacao, 'contestada')
  assert.equal(revisada.revisao.nota, 'Processo 2 é de homônimo')
})

test('escopo: o termo limita as fontes que podem ser consultadas', async () => {
  const { servico } = montar()
  const aut = servico.registrarAutorizacao('ana', autorizacaoValida({ escopos: ['cadastro', 'financeiro'] }))
  await assert.rejects(servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro', 'criminal'], idOperacao: idOp() }), e => e.codigo === 'fora_do_escopo')
  const a = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['financeiro', 'cadastro'], idOperacao: idOp() })
  assert.deepEqual(Object.keys(a.fontes), ['cadastro', 'financeiro'])
})

test('autorização vencida ou revogada impede consulta; revogação pode eliminar resultados', async () => {
  const { servico, avancarDias } = montar()
  const aut = servico.registrarAutorizacao('ana', autorizacaoValida({ validaAte: hoje(5) }))
  const a = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro'], idOperacao: idOp() })
  avancarDias(6)
  await assert.rejects(servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro'], idOperacao: idOp() }), e => e.codigo === 'autorizacao_vencida')

  const outra = servico.registrarAutorizacao('ana', autorizacaoValida({ concedidaEm: hoje(6), validaAte: hoje(30) }))
  await servico.executarAnalise('ana', { autorizacaoId: outra.id, fontes: ['cadastro'], idOperacao: idOp() })
  assert.throws(() => servico.revogarAutorizacao('ana', outra.id, {}), /eliminarAnalises/)
  const r = servico.revogarAutorizacao('ana', outra.id, { eliminarAnalises: true })
  assert.equal(r.situacao, 'revogada')
  assert.equal(r.analisesEliminadas, 1)
  await assert.rejects(servico.executarAnalise('ana', { autorizacaoId: outra.id, fontes: ['cadastro'], idOperacao: idOp() }), e => e.codigo === 'autorizacao_revogada')
  assert.ok(servico.obterAnalise('ana', a.id))
})

test('validação do registro: CPF, datas e termo que não é o que diz ser', () => {
  const { servico } = montar()
  assert.throws(() => servico.registrarAutorizacao('ana', autorizacaoValida({ cpf: '123.456.789-00' })), e => e.codigo === 'cpf_invalido')
  assert.throws(() => servico.registrarAutorizacao('ana', autorizacaoValida({ concedidaEm: hoje(1) })), /futuro/)
  assert.throws(() => servico.registrarAutorizacao('ana', autorizacaoValida({ validaAte: hoje(-1) })), /validaAte/)
  assert.throws(() => servico.registrarAutorizacao('ana', autorizacaoValida({ escopos: ['cadastro', 'cadastro'] })), /escopos/)
  assert.throws(() => servico.registrarAutorizacao('ana', autorizacaoValida({ termo: { tipo: 'application/pdf', base64: Buffer.from('não é pdf').toString('base64') } })), e => e.codigo === 'termo_invalido')
  const termo = servico.obterTermo('ana', servico.registrarAutorizacao('ana', autorizacaoValida()).id)
  assert.equal(termo.conteudo.subarray(0, 5).toString(), '%PDF-')
})

test('idempotência: repetir o idOperacao não chama o fornecedor de novo', async () => {
  let chamadas = 0
  const contador = { nome: 'contador', async consultar() { chamadas++; return { dados: { nome: 'Marina Exemplo', nascimento: '1987-05-14', situacao: 'Regular' } } } }
  const { servico } = montar({ fornecedores: { cadastro: contador, criminal: null, financeiro: null, judicial: null } })
  const aut = servico.registrarAutorizacao('ana', autorizacaoValida())
  const id = idOp()
  const [x, y] = await Promise.allSettled([
    servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro'], idOperacao: id }),
    servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro'], idOperacao: id }),
  ])
  assert.equal(x.status, 'fulfilled')
  assert.equal(y.reason.codigo, 'em_andamento')
  const z = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro'], idOperacao: id })
  assert.equal(z.reaproveitada, true)
  assert.equal(z.id, x.value.id)
  assert.equal(chamadas, 1)
  await assert.rejects(servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro', 'criminal'], idOperacao: id }), e => e.codigo === 'operacao_conflitante')
})

test('interrompida: execução derrubada pode ser repetida com a mesma chave de idempotência', async () => {
  const chaves = []
  const f = { nome: 'f', async consultar({ idempotencia }) { chaves.push(idempotencia); return { dados: { nome: 'Marina Exemplo', nascimento: '1987-05-14', situacao: 'Regular' } } } }
  const { servico, db } = montar({ fornecedores: { cadastro: f, criminal: null, financeiro: null, judicial: null } })
  const aut = servico.registrarAutorizacao('ana', autorizacaoValida())
  const id = idOp()
  await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro'], idOperacao: id })
  db.prepare("update analises set situacao = 'executando'").run()
  assert.equal(servico.recuperarInterrompidas(), 1)
  const r = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro'], idOperacao: id })
  assert.equal(r.situacao, 'concluida')
  assert.deepEqual(chaves, [`${id}:cadastro`, `${id}:cadastro`])
})

test('falhas isoladas: tempo esgotado, erro, resposta inválida e fonte sem integração', async () => {
  const lento = { nome: 'lento', consultar: ({ signal }) => new Promise((_, falhar) => signal.addEventListener('abort', () => falhar(new Error('abortado')))) }
  const quebrado = { nome: 'quebrado', async consultar() { throw new Error('CPF 52998224725 não encontrado') } }
  const torto = { nome: 'torto', async consultar() { return { dados: { registros: 'x' } } } }
  const { servico, db } = montar({ fornecedores: { cadastro: quebrado, criminal: null, financeiro: torto, judicial: lento } })
  const aut = servico.registrarAutorizacao('ana', autorizacaoValida())
  const a = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: TODAS, idOperacao: idOp() })
  assert.equal(a.fontes.judicial.situacao, 'falha')
  assert.equal(a.fontes.judicial.erro, 'tempo_esgotado')
  assert.equal(a.fontes.cadastro.erro, 'erro_fornecedor')
  assert.equal(a.fontes.financeiro.erro, 'resposta_invalida')
  assert.equal(a.fontes.criminal.situacao, 'sem_integracao')
  assert.equal(a.resumo.financeiro, undefined)
  assert.ok(!JSON.stringify(a).includes('52998224725'))
  const m = servico.metricas('admin', {})
  assert.equal(m.chamadasFornecedor.length, 3)
  assert.equal(db.prepare('select count(*) n from chamadas_fornecedor').get().n, 3)
})

test('cenários do simulador: falha e homônimo', async () => {
  const { servico } = montar()
  const aut = servico.registrarAutorizacao('ana', autorizacaoValida())
  const falha = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: TODAS, idOperacao: idOp(), cenario: 'falha' })
  assert.deepEqual(Object.values(falha.fontes).map(f => f.situacao), ['ok', 'falha', 'falha', 'ok'])
  const hom = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['judicial'], idOperacao: idOp(), cenario: 'homonimo' })
  assert.ok(hom.alertas.some(x => x.codigo === 'possivel_homonimo'))
  assert.ok(hom.alertas.some(x => x.codigo === 'cobertura_parcial'))
})

test('titular: acesso devolve tudo sobre o CPF e eliminação apaga sem deixar CPF no banco', async () => {
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), 'credores-'))
  const arquivo = path.join(pasta, 'teste.db')
  try {
    const { servico, db } = montar({ banco: arquivo })
    const aut = servico.registrarAutorizacao('ana', autorizacaoValida())
    servico.registrarAutorizacao('ana', autorizacaoValida({ cpf: CPF_OUTRO, nome: 'Outra Pessoa' }))
    await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: TODAS, idOperacao: idOp() })

    const acesso = servico.dadosDoTitular('admin', { cpf: CPF })
    assert.equal(acesso.autorizacoes.length, 1)
    assert.equal(acesso.analises.length, 1)
    assert.ok(acesso.analises[0].fontes.cadastro)

    db.exec('pragma wal_checkpoint(truncate)')
    const bruto = fs.readFileSync(arquivo).toString('latin1')
    for (const trecho of ['52998224725', '529.982.247-25', 'Marina Exemplo', 'Banco Exemplo']) assert.ok(!bruto.includes(trecho), `${trecho} em claro no banco`)

    const r = servico.eliminarTitular('admin', { cpf: CPF })
    assert.deepEqual(r, { eliminado: true, autorizacoes: 1, analises: 1, monitorados: 0 })
    assert.deepEqual(servico.dadosDoTitular('admin', { cpf: CPF }), { autorizacoes: [], analises: [], monitorados: [] })
    assert.equal(servico.dadosDoTitular('admin', { cpf: CPF_OUTRO }).autorizacoes.length, 1)
    assert.equal(db.prepare('select count(*) n from documentos').get().n, 0)
    const eventos = servico.listarAuditoria('admin', {})
    assert.ok(eventos.some(e => e.acao === 'titular.eliminado'))
    assert.ok(!JSON.stringify(eventos).includes('52998224725'))
    db.close()
  } finally { fs.rmSync(pasta, { recursive: true, force: true }) }
})

test('expurgo: análises vencem no prazo de retenção, autorizações depois do seu prazo', async () => {
  const { servico, avancarDias } = montar({ env: { RETENCAO_ANALISE_DIAS: '30', RETENCAO_AUTORIZACAO_DIAS: '60' } })
  const aut = servico.registrarAutorizacao('ana', autorizacaoValida({ validaAte: hoje(10) }))
  const a = await servico.executarAnalise('ana', { autorizacaoId: aut.id, fontes: ['cadastro'], idOperacao: idOp() })
  avancarDias(31)
  assert.deepEqual(servico.expurgar(), { analises: 1, autorizacoes: 0, auditoria: 0, monitorados: 0, novidades: 0 })
  assert.throws(() => servico.obterAnalise('ana', a.id), /nao_encontrado|não encontrado/)
  avancarDias(40)
  assert.equal(servico.expurgar().autorizacoes, 1)
})
