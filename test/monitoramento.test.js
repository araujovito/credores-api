'use strict'
// Monitoramento de processos pelo DataJud, com um DataJud falso em memória.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { ErroFonte } = require('../src/fornecedores/contrato')
const { criarServidor } = require('../src/servidor')
const { montar, autorizacaoValida, idOp, CHAVE_API, CPF } = require('./ajuda')

function cnj(n, ano, j, tr, origem) {
  const dv = String(98n - (BigInt(n + ano + j + tr + origem + '00') % 97n)).padStart(2, '0')
  return `${n}-${dv}.${ano}.${j}.${tr}.${origem}`
}
const POR_CPF = cnj('5001234', '2025', '8', '19', '0001')
const POR_NOME = cnj('0801111', '2024', '8', '19', '0038')
const OUTRO = cnj('5009999', '2023', '4', '02', '5101')

// Andamentos por número; o teste empurra novos andamentos entre verificações.
function datajudFalso() {
  const movimentos = new Map()
  const chamadas = []
  let falha = null
  return {
    movimentos, chamadas,
    falharCom: codigo => { falha = codigo },
    nome: 'datajud',
    async consultar(numero) {
      chamadas.push(numero.formatado)
      if (falha) throw new ErroFonte(falha)
      const movs = movimentos.get(numero.formatado) ?? []
      return {
        numeroCnj: numero.formatado, tribunal: numero.tribunal, encontrado: movs.length > 0,
        registros: movs.length ? [{ grau: 'G1', classe: { codigo: 7, nome: 'Procedimento Comum' }, orgaoJulgador: { nome: '1ª Vara' },
          dataAjuizamento: '2025-01-10', atualizadoEm: null, totalMovimentos: movs.length,
          movimentos: [...movs].sort((a, b) => b.data.localeCompare(a.data)) }] : [],
      }
    },
  }
}

const judicialFixo = {
  nome: 'fixo',
  async consultar() {
    return { dados: { completo: true, processos: [
      { numeroCnj: POR_CPF, polo: 'Réu', identificadoPor: 'cpf' },
      { numeroCnj: POR_NOME, polo: 'Autor', identificadoPor: 'nome' },
    ] } }
  },
}

async function preparar(extra = {}) {
  const dj = datajudFalso()
  const ctx = montar({ datajud: dj, fornecedores: { judicial: judicialFixo }, ...extra })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const analise = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  // A análise dispara a busca de andamentos em segundo plano: esperar e zerar o contador.
  await ctx.servico.aguardarSegundoPlano()
  dj.chamadas.length = 0
  return { ...ctx, dj, aut, analise }
}

const mov = (data, nome) => ({ data, codigo: 1, nome })

test('monitoramento: inclui pela análise só os achados pelo CPF; nome só se listado', async () => {
  const { servico, aut, analise } = await preparar()
  const r = servico.incluirMonitoramento('op1', aut.id, { analiseId: analise.id })
  assert.deepEqual(r.incluidos.map(m => m.numeroCnj), [POR_CPF])
  assert.equal(r.incluidos[0].tribunal, 'TJRJ')

  const r2 = servico.incluirMonitoramento('op1', aut.id, { analiseId: analise.id, numeros: [POR_NOME, '123'] })
  assert.deepEqual(r2.incluidos.map(m => m.numeroCnj), [POR_NOME])
  assert.equal(r2.jaMonitorados.length, 1)
  assert.equal(r2.recusados.length, 1)

  assert.throws(() => servico.incluirMonitoramento('op1', aut.id, {}), e => e.status === 400)
  assert.equal(servico.listarMonitoramento('op1', { autorizacaoId: aut.id }).length, 2)
})

test('monitoramento: linha de base, novidades, encerramento por revogação e limite do DataJud', async () => {
  const { servico, aut, dj, avancarDias, db } = await preparar()
  servico.incluirMonitoramento('op1', aut.id, { numeros: [POR_CPF, OUTRO] })
  dj.movimentos.set(POR_CPF, [mov('2025-01-10T10:00:00.000Z', 'Distribuição')])

  let v = await servico.verificarMonitoramento('sistema')
  assert.equal(v.verificados, 2)
  assert.equal(v.comNovidade, 0, 'primeira verificação é só a linha de base')
  assert.equal(v.pendentes, 0)

  // Antes do intervalo, nada é consultado de novo.
  v = await servico.verificarMonitoramento('sistema')
  assert.equal(v.verificados, 0)
  assert.equal(dj.chamadas.length, 2)

  dj.movimentos.get(POR_CPF).push(mov('2026-12-15T10:00:00.000Z', 'Sentença'), mov('2026-12-18T10:00:00.000Z', 'Publicação'))
  avancarDias(8)
  v = await servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 1)
  const lista = servico.listarMonitoramento('op1', { autorizacaoId: aut.id })
  assert.equal(lista[0].numeroCnj, POR_CPF, 'com novidade aparece primeiro')
  const m = servico.obterMonitorado('op1', lista[0].id)
  assert.equal(m.novidades.length, 1)
  assert.deepEqual(m.novidades[0].movimentos.map(x => x.nome), ['Publicação', 'Sentença'])
  assert.equal(m.estado.registros[0].totalMovimentos, 3)
  assert.equal(m.ultimoMovimentoEm, '2026-12-18T10:00:00.000Z')

  // Limite do DataJud: para o ciclo sem insistir.
  avancarDias(8)
  dj.falharCom('limite_fornecedor')
  const antes = dj.chamadas.length
  v = await servico.verificarMonitoramento('sistema')
  assert.equal(v.interrompidaPorLimite, true)
  assert.equal(dj.chamadas.length, antes + 1)
  dj.falharCom(null)

  // Revogada a autorização, o acompanhamento para e nada mais é consultado.
  servico.revogarAutorizacao('admin', aut.id, { eliminarAnalises: false })
  assert.ok(servico.listarMonitoramento('op1', { autorizacaoId: aut.id }).every(x => x.situacao === 'encerrado' && x.motivoEncerramento === 'autorizacao_revogada'))
  avancarDias(8)
  const n = dj.chamadas.length
  await servico.verificarMonitoramento('sistema')
  assert.equal(dj.chamadas.length, n)
  assert.throws(() => servico.incluirMonitoramento('op1', aut.id, { numeros: [POR_CPF] }), e => e.status === 403)

  // Expurgo: encerrados somem depois da retenção das análises.
  avancarDias(31)
  servico.expurgar()
  assert.equal(db.prepare('select count(*) n from monitorados').get().n, 0)
})

test('monitoramento: vencimento encerra; escopo exigido; titular vê e elimina; nada em claro no banco', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'credores-mon-'))
  const arquivo = path.join(dir, 'db.sqlite')
  try {
    const { servico, aut, avancarDias, db } = await preparar({ banco: arquivo })
    servico.incluirMonitoramento('op1', aut.id, { numeros: [POR_CPF] })
    db.exec('pragma wal_checkpoint(truncate)')
    const bruto = fs.readFileSync(arquivo).toString('latin1')
    assert.ok(!bruto.includes(POR_CPF) && !bruto.includes(POR_CPF.replace(/\D/g, '')), 'número do processo cifrado')

    const acesso = servico.dadosDoTitular('admin', { cpf: CPF })
    assert.equal(acesso.monitorados.length, 1)
    assert.equal(acesso.monitorados[0].numeroCnj, POR_CPF)

    const semJudicial = servico.registrarAutorizacao('op1', autorizacaoValida({ escopos: ['cadastro'] }))
    assert.throws(() => servico.incluirMonitoramento('op1', semJudicial.id, { numeros: [POR_CPF] }), e => e.codigo === 'fora_do_escopo')

    avancarDias(120)
    const v = await servico.verificarMonitoramento('sistema')
    assert.equal(v.encerrados, 1)
    assert.equal(servico.listarMonitoramento('op1', {})[0].motivoEncerramento, 'autorizacao_vencida')

    const e = servico.eliminarTitular('admin', { cpf: CPF })
    assert.equal(e.monitorados, 1)
    db.close()
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('monitoramento: rotas HTTP e DataJud desligado', async () => {
  const { servico, config, aut } = await preparar()
  const s = criarServidor({ servico, config, log: {} })
  await new Promise(ok => s.listen(0, '127.0.0.1', ok))
  const base = `http://127.0.0.1:${s.address().port}`
  const h = { authorization: `Bearer ${CHAVE_API}`, 'x-operador': 'op1', 'content-type': 'application/json' }
  try {
    let r = await fetch(`${base}/v1/autorizacoes/${aut.id}/monitoramento`, { method: 'POST', headers: h, body: JSON.stringify({ numeros: [POR_CPF] }) })
    assert.equal(r.status, 201)
    const id = (await r.json()).incluidos[0].id
    r = await fetch(`${base}/v1/monitoramento/verificacao`, { method: 'POST', headers: h, body: '{}' })
    assert.equal((await r.json()).verificados, 1)
    r = await fetch(`${base}/v1/monitoramento?autorizacaoId=${aut.id}`, { headers: h })
    assert.equal((await r.json()).monitorados.length, 1)
    r = await fetch(`${base}/v1/monitoramento/${id}`, { headers: h })
    assert.equal((await r.json()).numeroCnj, POR_CPF)
    r = await fetch(`${base}/v1/monitoramento/${id}/encerramento`, { method: 'POST', headers: h, body: '{}' })
    assert.equal((await r.json()).situacao, 'encerrado')
    r = await fetch(`${base}/v1/monitoramento/${id}/encerramento`, { method: 'POST', headers: h, body: '{}' })
    assert.equal(r.status, 409)
  } finally { await new Promise(ok => s.close(ok)) }

  const { servico: semDj, aut: a2 } = await preparar({ datajud: null })
  assert.throws(() => semDj.incluirMonitoramento('op1', a2.id, { numeros: [POR_CPF] }), e => e.codigo === 'datajud_desativado')
  await assert.rejects(semDj.verificarMonitoramento('sistema'), e => e.codigo === 'datajud_desativado')
})

test('andamentos: análise sai na hora e é completada em segundo plano com a situação de cada processo', async () => {
  const dj = datajudFalso()
  dj.movimentos.set(POR_CPF, [mov('2025-01-10T10:00:00.000Z', 'Distribuição'), { data: '2026-04-08T10:00:00.000Z', codigo: 246, nome: 'Definitivo' }])
  dj.movimentos.set(POR_NOME, [mov('2025-02-01T10:00:00.000Z', 'Distribuição'), { data: '2025-03-01T10:00:00.000Z', codigo: 22, nome: 'Baixa Definitiva' }, { data: '2026-01-05T10:00:00.000Z', codigo: 893, nome: 'Desarquivamento' }])
  const ctx = montar({ datajud: dj, fornecedores: { judicial: judicialFixo } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  assert.equal(a.andamentos.situacao, 'pendente', 'a resposta não espera o DataJud')
  assert.equal(a.andamentos.total, 2)

  await ctx.servico.aguardarSegundoPlano()
  const b = ctx.servico.obterAnalise('op1', a.id)
  assert.equal(b.andamentos.situacao, 'concluido')
  assert.deepEqual(b.andamentos.resumo, { ativos: 1, encerrados: 1, indefinidos: 0, falhas: 0, naoConsultados: 0 })
  assert.equal(b.andamentos.processos[POR_CPF].situacao, 'encerrado')
  assert.equal(b.andamentos.processos[POR_CPF].ultimoMovimento.nome, 'Definitivo')
  assert.equal(b.andamentos.processos[POR_CPF].ajuizadoEm, '2025-01-10')
  assert.equal(b.andamentos.processos[POR_NOME].situacao, 'ativo', 'desarquivado depois da baixa volta a ativo')
  assert.equal(b.resumo.judicial.quantidade, 2, 'o resto da análise fica intacto')

  assert.throws(() => ctx.servico.atualizarAndamentos('op1', a.id), e => e.codigo === 'sem_processos', 'tudo consultado: nada a repetir')

  // Limite do DataJud na primeira busca: fica parcial; a repetição consulta só o que faltou
  // e preserva o que já tinha sido obtido.
  const outro = ctx.servico.registrarAutorizacao('op1', autorizacaoValida({ cpf: '111.444.777-35' }))
  let falhas = 1
  const consultarOriginal = dj.consultar
  dj.consultar = async n => { if (n.formatado === POR_NOME && falhas-- > 0) throw new ErroFonte('http_504'); return consultarOriginal(n) }
  const p = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: outro.id, fontes: ['judicial'] })
  await ctx.servico.aguardarSegundoPlano()
  let c = ctx.servico.obterAnalise('op1', p.id)
  assert.equal(c.andamentos.situacao, 'parcial')
  assert.deepEqual(c.andamentos.resumo, { ativos: 0, encerrados: 1, indefinidos: 0, falhas: 1, naoConsultados: 0 })
  const antes = dj.chamadas.length
  const r = ctx.servico.atualizarAndamentos('op1', p.id)
  assert.equal(r.andamentos.situacao, 'pendente')
  assert.equal(r.andamentos.processos[POR_CPF].situacao, 'encerrado', 'o que já tinha sido obtido continua visível')
  assert.throws(() => ctx.servico.atualizarAndamentos('op1', p.id), e => e.codigo === 'em_andamento')
  await ctx.servico.aguardarSegundoPlano()
  c = ctx.servico.obterAnalise('op1', p.id)
  assert.equal(c.andamentos.situacao, 'concluido')
  assert.deepEqual(c.andamentos.resumo, { ativos: 1, encerrados: 1, indefinidos: 0, falhas: 0, naoConsultados: 0 })
  assert.equal(dj.chamadas.length, antes + 1, 'só o processo que tinha falhado foi consultado de novo')

  // "pendente" que sobrou de um reinício do serviço aparece como interrompido e pode ser repetido.
  const linha = ctx.db.prepare('select resultado from analises where id = ?').get(p.id)
  const { cifrarJson, decifrarJson } = require('../src/cripto')
  const bruto = decifrarJson(ctx.config.chaveCifra, linha.resultado, `analise:${p.id}`)
  ctx.db.prepare('update analises set resultado = ? where id = ?').run(cifrarJson(ctx.config.chaveCifra, { ...bruto, andamentos: { situacao: 'pendente', total: 2, processos: {} } }, `analise:${p.id}`), p.id)
  assert.equal(ctx.servico.obterAnalise('op1', p.id).andamentos.situacao, 'interrompido')
  ctx.servico.atualizarAndamentos('op1', p.id)

  // Titular eliminado durante a busca: nada é regravado.
  ctx.servico.eliminarTitular('admin', { cpf: '111.444.777-35' })
  await ctx.servico.aguardarSegundoPlano()
  assert.equal(ctx.db.prepare('select count(*) n from analises where id = ?').get(p.id).n, 0)

  // Desligado por configuração ou sem DataJud: a análise não ganha o bloco.
  const semDj = montar({ datajud: null, fornecedores: { judicial: judicialFixo } })
  const aut2 = semDj.servico.registrarAutorizacao('op1', autorizacaoValida())
  const d = await semDj.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut2.id, fontes: ['judicial'] })
  assert.equal(d.andamentos, undefined)
  assert.throws(() => semDj.servico.atualizarAndamentos('op1', d.id), e => e.codigo === 'datajud_desativado')
})

test('situação estimada: baixa no 2º grau não encerra; sem grau de origem fica indefinida', () => {
  const { situacaoEstimada } = require('../src/datajud')
  const reg = (grau, ...codigos) => ({ grau, movimentos: codigos.map(c => ({ codigo: c })) })
  assert.equal(situacaoEstimada([]), 'nao_encontrado')
  assert.equal(situacaoEstimada([reg('G1', 11010), reg('G2', 22)]), 'ativo')
  assert.equal(situacaoEstimada([reg('G1', 22, 11010), reg('G2', 22)]), 'encerrado')
  assert.equal(situacaoEstimada([reg('G2', 22)]), 'indefinida')
  assert.equal(situacaoEstimada([reg('JE', 893, 246)]), 'ativo')
})

test('publicações na análise: ligadas por configuração, entram junto dos andamentos; falha do DJEN não impede o DataJud', async () => {
  const dj = datajudFalso()
  dj.movimentos.set(POR_CPF, [mov('2025-01-10T10:00:00.000Z', 'Distribuição')])
  const chamadas = []
  const djen = { publicacoesDoProcesso: async (digitos, opcoes) => {
    chamadas.push([digitos, opcoes.maximo])
    if (digitos === POR_NOME.replace(/\D/g, '')) throw new ErroFonte('limite_fornecedor')
    return { total: 7, partes: [{ nome: 'MARINA EXEMPLO', polo: 'Réu' }, { nome: 'BANCO EXEMPLO S A', polo: 'Autor' }], publicacoes: [{ data: '2026-12-01', tipo: 'Intimação', documento: 'Sentença', orgao: '1ª Vara', texto: 'JULGO PROCEDENTE' }] }
  } }
  const ctx = montar({ datajud: dj, djen, env: { PUBLICACOES_DJEN: 'ativado', PUBLICACOES_MAX_POR_PROCESSO: '3' }, fornecedores: { judicial: judicialFixo } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await ctx.servico.aguardarSegundoPlano()
  const p = ctx.servico.obterAnalise('op1', a.id).andamentos.processos
  assert.equal(p[POR_CPF].situacao, 'ativo')
  assert.deepEqual(p[POR_CPF].partes.map(x => `${x.polo}: ${x.nome}`), ['Réu: MARINA EXEMPLO', 'Autor: BANCO EXEMPLO S A'])
  assert.equal(p[POR_CPF].publicacoes[0].texto, 'JULGO PROCEDENTE')
  assert.equal(p[POR_CPF].totalPublicacoes, 7)
  assert.equal(p[POR_NOME].erroPublicacoes, 'limite_fornecedor')
  assert.equal(p[POR_NOME].situacao, 'nao_encontrado', 'o DataJud foi consultado mesmo com o DJEN falhando')
  assert.deepEqual(chamadas[0], [POR_CPF.replace(/\D/g, ''), 3])
  // Texto fica cifrado e some com a eliminação.
  assert.equal(ctx.db.prepare("select count(*) n from chamadas_fornecedor where fonte = 'publicacoes'").get().n, 2)
  ctx.servico.eliminarTitular('admin', { cpf: CPF })
  assert.equal(ctx.db.prepare('select count(*) n from analises').get().n, 0)

  // Desligado (padrão): o DJEN não é chamado.
  const outras = []
  const semPub = montar({ datajud: dj, djen: { publicacoesDoProcesso: async d => { outras.push(d); return { total: 0, partes: [], publicacoes: [] } } }, fornecedores: { judicial: judicialFixo } })
  const aut2 = semPub.servico.registrarAutorizacao('op1', autorizacaoValida())
  await semPub.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut2.id, fontes: ['judicial'] })
  await semPub.servico.aguardarSegundoPlano()
  assert.equal(outras.length, 0)
})

test('identidade na análise: sinais do DJEN, decisão por processo, homônimo apagado na hora', async () => {
  const dj = datajudFalso()
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: [
    { numeroCnj: POR_CPF, polo: 'Réu', classe: 'Execução', situacao: 'Ativo', identificadoPor: 'cpf' },
    { numeroCnj: POR_NOME, polo: 'Autor', classe: 'Procedimento', situacao: 'Ativo', identificadoPor: 'nome' },
    { numeroCnj: OUTRO, polo: 'Réu', classe: 'Cobrança', situacao: 'Ativo', identificadoPor: 'nome' },
  ] }, custoCentavos: 0 }) }
  const pedidos = []
  const djen = { publicacoesDoProcesso: async (digitos, o) => {
    pedidos.push(o)
    const base = { total: 1, partes: [{ nome: 'MARINA EXEMPLO', polo: 'Réu' }], advogados: [], publicacoes: [{ data: '2026-12-01', texto: 'texto da decisão' }] }
    if (digitos === POR_NOME.replace(/\D/g, '')) return { ...base, cpfNoTexto: 'completo', outroCpfJuntoAoNome: false }
    if (digitos === OUTRO.replace(/\D/g, '')) return { ...base, cpfNoTexto: null, outroCpfJuntoAoNome: true }
    return { ...base, cpfNoTexto: null, outroCpfJuntoAoNome: false }
  } }
  // Só a conferência ligada: os sinais ficam, o texto das publicações não.
  const ctx = montar({ datajud: dj, djen, env: { IDENTIDADE_DJEN: 'ativado' }, fornecedores: { judicial } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  assert.equal(a.resumo.judicial.reu.length + a.resumo.judicial.autor.length, 3)
  assert.throws(() => ctx.servico.decidirIdentidade('op2', a.id, { nota: 'x', decisoes: [{ numero: OUTRO, decisao: 'homonimo' }] }), e => e.codigo === 'em_andamento')
  await ctx.servico.aguardarSegundoPlano()
  assert.equal(pedidos[0].cpf, CPF.replace(/\D/g, ''), 'o CPF do titular vai só para a comparação local')
  let c = ctx.servico.obterAnalise('op1', a.id)
  const ident = n => c.andamentos.processos[n].identidade
  assert.deepEqual(ident(POR_CPF), { conclusao: 'confirmado', sinais: ['identificado_por_cpf'] })
  assert.deepEqual(ident(POR_NOME), { conclusao: 'confirmado', sinais: ['cpf_no_texto'] })
  assert.deepEqual(ident(OUTRO), { conclusao: 'homonimo_provavel', sinais: ['outro_cpf_junto_ao_nome'] })
  assert.equal(c.andamentos.processos[POR_NOME].publicacoes, undefined, 'texto não é guardado sem PUBLICACOES_DJEN')
  const porNumero = Object.fromEntries([...c.resumo.judicial.autor, ...c.resumo.judicial.reu].map(p => [p.numeroCnj, p]))
  assert.equal(porNumero[POR_NOME].revisarIdentidade, false, 'CPF no texto encerra a dúvida')
  assert.equal(porNumero[OUTRO].revisarIdentidade, true)
  assert.equal(porNumero[OUTRO].identidade, 'homonimo_provavel')
  assert.deepEqual(c.alertas.filter(x => /homonimo/.test(x.codigo)).map(x => x.codigo), ['possivel_homonimo', 'homonimo_provavel'])

  // Confirmado pelo texto entra sozinho no monitoramento; o provável homônimo, não.
  const m = ctx.servico.incluirMonitoramento('op1', aut.id, { analiseId: a.id, numeros: [OUTRO] })
  assert.equal(m.incluidos.length, 3)

  // Decisão: mesma regra da revisão (não pode ser quem executou), número tem de estar na análise.
  const decidir = (op, decisoes, nota = 'Conferido com o titular') => ctx.servico.decidirIdentidade(op, a.id, { decisoes, nota })
  assert.throws(() => decidir('op1', [{ numero: OUTRO, decisao: 'homonimo' }]), e => e.codigo === 'revisor_igual_executor')
  assert.throws(() => decidir('op2', [{ numero: POR_CPF, decisao: 'homonimo' }]), e => e.codigo === 'identificado_por_cpf')
  assert.throws(() => decidir('op2', [{ numero: '0009999-48.2025.8.19.0001', decisao: 'titular' }]), e => ['processo_nao_encontrado', 'numero_invalido'].includes(e.codigo))
  assert.throws(() => decidir('op2', [{ numero: OUTRO, decisao: 'talvez' }]), e => e.status === 400)
  assert.throws(() => decidir('op2', []), e => e.status === 400)
  // Falha no meio não aplica nada (tudo ou nada).
  assert.throws(() => decidir('op2', [{ numero: OUTRO, decisao: 'homonimo' }, { numero: POR_CPF, decisao: 'homonimo' }]), e => e.codigo === 'identificado_por_cpf')
  assert.ok(ctx.servico.obterAnalise('op1', a.id).andamentos.processos[OUTRO])

  c = decidir('op2', [{ numero: OUTRO, decisao: 'homonimo' }])
  const bruto = JSON.stringify(c)
  assert.ok(!bruto.includes(OUTRO), 'o processo do homônimo some da análise inteira')
  assert.equal(c.resumo.judicial.quantidade, 2)
  assert.equal(c.andamentos.total, 2)
  assert.equal(c.homonimosDescartados, 1)
  assert.ok(!c.alertas.some(x => /homonimo/.test(x.codigo)), 'sem pendência de identidade')
  assert.equal(ctx.db.prepare("select count(*) n from monitorados where situacao = 'ativo'").get().n, 2, 'sai também do monitoramento')
  const aud = ctx.db.prepare("select detalhe from auditoria where acao = 'analise.identidade_decidida'").all()
  assert.equal(aud.length, 1)
  assert.ok(!aud[0].detalhe.includes('5009999'), 'auditoria guarda só o HMAC do número')
  // Repetir os andamentos não traz o processo de volta.
  assert.throws(() => ctx.servico.atualizarAndamentos('op1', a.id), e => e.codigo === 'sem_processos')
})

test('identidade: conferência manual confirma processo sem sinal', async () => {
  const dj = datajudFalso()
  const ctx = montar({ datajud: dj, fornecedores: { judicial: judicialFixo } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await ctx.servico.aguardarSegundoPlano()
  assert.equal(ctx.servico.obterAnalise('op1', a.id).andamentos.processos[POR_NOME].identidade.conclusao, 'sem_sinal')
  const c = ctx.servico.decidirIdentidade('op2', a.id, { nota: 'Titular confirmou por telefone', decisoes: [{ numero: POR_NOME, decisao: 'titular' }] })
  assert.deepEqual(c.andamentos.processos[POR_NOME].identidade, { conclusao: 'confirmado', sinais: ['conferido_na_revisao'] })
  assert.ok(!c.alertas.some(x => x.codigo === 'possivel_homonimo'))
  assert.equal(c.identidades[POR_NOME].por, 'op2')
  assert.equal(ctx.servico.incluirMonitoramento('op1', aut.id, { analiseId: a.id }).incluidos.length, 2)
})

test('processos declarados pelo titular: confirmam, entram mesmo sem busca achar e destacam o que ficou de fora', async () => {
  const dj = datajudFalso()
  dj.movimentos.set(OUTRO, [mov('2025-03-01T10:00:00.000Z', 'Distribuição')])
  const ctx = montar({ datajud: dj, fornecedores: { judicial: judicialFixo } })
  assert.throws(() => ctx.servico.registrarAutorizacao('op1', autorizacaoValida({ processosDeclarados: ['123'] })), e => e.codigo === 'numero_invalido')
  assert.throws(() => ctx.servico.registrarAutorizacao('op1', autorizacaoValida({ processosDeclarados: 'x' })), e => e.status === 400)
  // Declara o achado pelo nome e um que nenhuma busca traz; não declara o achado pelo CPF.
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida({ processosDeclarados: [POR_NOME, OUTRO.replace(/\D/g, ''), POR_NOME] }))
  assert.deepEqual(aut.processosDeclarados, [POR_NOME, OUTRO])
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  const todos = [...a.resumo.judicial.autor, ...a.resumo.judicial.reu, ...a.resumo.judicial.outros]
  const p = Object.fromEntries(todos.map(x => [x.numeroCnj, x]))
  assert.equal(a.resumo.judicial.quantidade, 3)
  assert.equal(p[POR_NOME].revisarIdentidade, false, 'declarado: não é homônimo')
  assert.equal(p[POR_NOME].identidade, 'confirmado')
  assert.equal(p[OUTRO].identificadoPor, 'declaracao')
  assert.equal(p[OUTRO].revisarIdentidade, false)
  assert.equal(p[POR_CPF].naoDeclarado, true)
  const codigos = a.alertas.map(x => x.codigo)
  assert.ok(codigos.includes('processo_nao_declarado') && codigos.includes('declarado_nao_encontrado'))
  assert.ok(!codigos.includes('possivel_homonimo'))
  await ctx.servico.aguardarSegundoPlano()
  const c = ctx.servico.obterAnalise('op1', a.id)
  assert.equal(c.andamentos.processos[OUTRO].situacao, 'ativo', 'o declarado também ganha andamentos')
  assert.deepEqual(c.andamentos.processos[OUTRO].identidade, { conclusao: 'confirmado', sinais: ['declarado_pelo_titular'] })
  assert.throws(() => ctx.servico.decidirIdentidade('op2', a.id, { nota: 'x', decisoes: [{ numero: POR_NOME, decisao: 'homonimo' }] }), e => e.codigo === 'declarado_pelo_titular')
  assert.equal(ctx.servico.incluirMonitoramento('op1', aut.id, { analiseId: a.id }).incluidos.length, 3)
})

test('identidade (revisão da rodada 1): confirmado não se descarta, descarte vale para o titular inteiro, revisão reabre', async () => {
  const dj = datajudFalso()
  // Fornecedor que devolve o número sem máscara: tudo tem de casar pelos dígitos.
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: [
    { numeroCnj: POR_CPF, polo: 'Réu', classe: 'Execução', situacao: 'Ativo', identificadoPor: 'cpf' },
    { numeroCnj: POR_NOME.replace(/\D/g, ''), polo: 'Autor', classe: 'Procedimento', situacao: 'Ativo', identificadoPor: 'nome' },
    { numeroCnj: OUTRO, polo: 'Réu', classe: 'Cobrança', situacao: 'Ativo', identificadoPor: 'nome' },
  ] }, custoCentavos: 0 }) }
  let limite = true
  const chamadasDjen = []
  const djen = { publicacoesDoProcesso: async digitos => {
    chamadasDjen.push(digitos)
    if (limite) throw new ErroFonte('limite_fornecedor')
    return { total: 1, partes: [{ nome: 'MARINA EXEMPLO', polo: 'Réu' }, { nome: 'TERCEIRO SIGILOSO', polo: 'Autor' }], advogados: [{ nome: 'DR. X', oab: 'RJ1' }], publicacoes: [{ data: '2026-12-01', texto: 'texto da decisão' }],
      cpfNoTexto: digitos === POR_NOME.replace(/\D/g, '') ? 'completo' : null, outroCpfJuntoAoNome: false }
  } }
  const ctx = montar({ datajud: dj, djen, env: { PUBLICACOES_DJEN: 'ativado' }, fornecedores: { judicial } })
  const analisar = async autId => { const x = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: autId, fontes: ['judicial'] }); await ctx.servico.aguardarSegundoPlano(); return x }
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const aut2 = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await analisar(aut.id)

  // DJEN no limite: a conferência fica pendente (parcial) e pode ser refeita sem repetir o DataJud.
  let c = ctx.servico.obterAnalise('op1', a.id)
  assert.equal(c.andamentos.situacao, 'parcial')
  assert.equal(chamadasDjen.length, 1, 'parou no primeiro 429')
  const noDatajud = dj.chamadas.length
  limite = false
  ctx.servico.atualizarAndamentos('op1', a.id)
  await ctx.servico.aguardarSegundoPlano()
  c = ctx.servico.obterAnalise('op1', a.id)
  assert.equal(c.andamentos.situacao, 'concluido')
  assert.equal(dj.chamadas.length, noDatajud, 'só o DJEN foi refeito')
  assert.equal(c.andamentos.processos[POR_NOME].identidade.conclusao, 'confirmado', 'número sem máscara recebe os sinais')
  assert.throws(() => ctx.servico.atualizarAndamentos('op1', a.id), e => e.codigo === 'sem_processos')

  const b = await analisar(aut.id)       // segunda análise, mesma autorização
  const d = await analisar(aut2.id)      // terceira, outra autorização do mesmo CPF
  ctx.servico.incluirMonitoramento('op1', aut.id, { numeros: [OUTRO] })
  ctx.servico.incluirMonitoramento('op1', aut2.id, { numeros: [OUTRO] })
  ctx.servico.revisarAnalise('op2', a.id, { decisao: 'conferida', nota: 'Tudo conferido' })

  const decidir = (decisoes, nota = 'Titular mora em outro estado; não é ele') => ctx.servico.decidirIdentidade('op2', a.id, { decisoes, nota })
  assert.throws(() => ctx.servico.decidirIdentidade('op2', a.id, { decisoes: [{ numero: OUTRO, decisao: 'homonimo' }] }), e => e.status === 400, 'nota é obrigatória')
  assert.throws(() => decidir([{ numero: OUTRO, decisao: 'titular' }, { numero: OUTRO.replace(/\D/g, ''), decisao: 'homonimo' }]), e => e.codigo === 'numero_repetido')
  assert.throws(() => decidir([{ numero: POR_NOME, decisao: 'homonimo' }]), e => e.codigo === 'identidade_confirmada', 'CPF do titular no texto: não se descarta')
  // Confirmado na revisão só se descarta depois de desfazer a confirmação.
  decidir([{ numero: OUTRO, decisao: 'titular' }])
  assert.throws(() => decidir([{ numero: OUTRO, decisao: 'homonimo' }]), e => e.codigo === 'identidade_confirmada')
  assert.throws(() => decidir([{ numero: POR_CPF, decisao: 'pendente' }]), e => e.codigo === 'sem_decisao')
  decidir([{ numero: OUTRO, decisao: 'pendente' }])
  c = ctx.servico.obterAnalise('op1', a.id)
  assert.equal(c.revisao.situacao, 'pendente', 'decisão depois da revisão reabre a revisão')
  assert.equal(c.revisaoAnterior.nota, 'Tudo conferido')

  c = decidir([{ numero: OUTRO, decisao: 'homonimo' }])
  assert.equal(c.andamentos.situacao, 'concluido')
  assert.deepEqual(c.andamentos.resumo, { ativos: 0, encerrados: 0, indefinidos: 2, falhas: 0, naoConsultados: 0 })
  assert.equal(c.decisoesIdentidade.at(-1).nota, 'Titular mora em outro estado; não é ele')
  // Some de todas as análises e de todo o monitoramento do titular.
  const tudo = JSON.stringify(ctx.servico.dadosDoTitular('admin', { cpf: CPF }))
  assert.ok(!tudo.includes(OUTRO) && !tudo.includes(OUTRO.replace(/\D/g, '')), 'nenhum resto do homônimo')
  for (const outra of [b, d]) assert.equal(ctx.servico.obterAnalise('op1', outra.id).homonimosDescartados, 1)
  assert.equal(ctx.db.prepare('select count(*) n from monitorados').get().n, 0)
  assert.equal(ctx.db.prepare("select count(*) n from auditoria where acao = 'monitoramento.encerrado' and detalhe like '%homonimo%'").get().n, 2)
  const aud = ctx.db.prepare("select detalhe from auditoria where acao = 'analise.identidade_decidida' order by id desc").get().detalhe
  assert.ok(aud.includes('sem_sinal') && aud.includes('outrasAnalises') && !aud.includes('5009999'))

  // Análise nova não traz o descartado de volta; desfazer o descarte libera.
  const nova = await analisar(aut.id)
  assert.equal(nova.resumo.judicial.quantidade, 2)
  assert.equal(nova.homonimosDescartados, 1)
  ctx.servico.decidirIdentidade('op2', nova.id, { nota: 'Descarte feito por engano', decisoes: [{ numero: OUTRO, decisao: 'pendente' }] })
  const volta = await analisar(aut.id)
  assert.equal(volta.resumo.judicial.quantidade, 3)

  // Resposta ao titular: de processo não confirmado não vão partes, advogados nem texto.
  const acesso = ctx.servico.dadosDoTitular('admin', { cpf: CPF })
  const ultimo = acesso.analises.at(-1).andamentos.processos
  assert.equal(ultimo[OUTRO].terceirosOmitidos, true)
  assert.ok(!JSON.stringify(ultimo[OUTRO]).includes('TERCEIRO SIGILOSO'))
  assert.ok(ultimo[POR_NOME].partes.length, 'do confirmado, vai')

  // Quem repetiu a execução também é executor.
  ctx.db.prepare('update analises set reexecutada_por = ? where id = ?').run('op3', b.id)
  assert.throws(() => ctx.servico.revisarAnalise('OP3', b.id, { decisao: 'conferida', nota: 'ok' }), e => e.codigo === 'revisor_igual_executor')
  assert.throws(() => ctx.servico.decidirIdentidade('op3', b.id, { nota: 'x', decisoes: [{ numero: POR_NOME, decisao: 'titular' }] }), e => e.codigo === 'revisor_igual_executor')

  // Eliminação leva a lembrança dos descartes.
  ctx.servico.decidirIdentidade('op2', volta.id, { nota: 'Conferido de novo: não é o titular', decisoes: [{ numero: OUTRO, decisao: 'homonimo' }] })
  assert.equal(ctx.db.prepare('select count(*) n from homonimos_descartados').get().n, 1)
  ctx.servico.eliminarTitular('admin', { cpf: CPF })
  assert.equal(ctx.db.prepare('select count(*) n from homonimos_descartados').get().n, 0)
})

test('monitoramento: publicação nova no diário vira novidade com o texto; falha do DJEN não derruba a verificação', async () => {
  const dj = datajudFalso()
  dj.movimentos.set(POR_CPF, [mov('2025-01-10T10:00:00.000Z', 'Distribuição')])
  // Como o leitor real: cada publicação tem chave estável (id do diário); o texto só vem das "maximo" mais recentes.
  let pubs = [{ id: 1, data: '2026-11-01', documento: 'Despacho', orgao: '1ª Vara', texto: 'Cite-se.' }]
  let falha = null, chamadasDjen = 0
  const djen = { publicacoesDoProcesso: async (_n, { maximo }) => { chamadasDjen++; if (falha) throw new ErroFonte(falha)
    return { total: pubs.length, partes: [], advogados: [], chaves: pubs.map(x => `p2|${x.id}`), publicacoes: pubs.slice(0, maximo).map(({ id, ...x }) => ({ chave: `p2|${id}`, ...x })) } } }
  const ctx = montar({ datajud: dj, djen, env: { PUBLICACOES_DJEN: 'ativado' }, fornecedores: {} })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const [m] = ctx.servico.incluirMonitoramento('op1', aut.id, { numeros: [POR_CPF] }).incluidos
  let v = await ctx.servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 0, 'primeira verificação: linha de base, também das publicações')
  pubs = [{ id: 2, data: '2026-12-15', documento: 'Sentença', orgao: '1ª Vara', texto: 'JULGO PROCEDENTE o pedido.' }, ...pubs]
  ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 1)
  const novidade = ctx.servico.obterMonitorado('op1', m.id).novidades[0]
  assert.equal(novidade.novos, 1)
  assert.deepEqual(novidade.movimentos[0], { tipo: 'publicacao', data: '2026-12-15', nome: 'Sentença', orgao: '1ª Vara', texto: 'JULGO PROCEDENTE o pedido.' })
  // DJEN fora do ar: a verificação segue pelo DataJud e nada vira novidade falsa quando ele volta.
  falha = 'http_503'
  ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
  assert.deepEqual([v.verificados, v.falhas, v.falhasPublicacoes, v.comNovidade], [1, 0, 1, 0])
  assert.equal(ctx.db.prepare('select ultimo_erro e from monitorados where id = ?').get(m.id).e, 'publicacoes:http_503', 'a falha do diário fica visível')
  falha = null
  ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 0)
  assert.equal(ctx.db.prepare('select ultimo_erro e from monitorados where id = ?').get(m.id).e, null)
  // A mesma publicação com o texto corrigido no diário (mesmo id) não é novidade.
  pubs = pubs.map(x => (x.id === 2 ? { ...x, texto: 'JULGO PROCEDENTE o pedido formulado.' } : x))
  ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 0)
  // Sete novas de uma vez, com texto guardado só das 5 mais recentes: as outras duas são avisadas, não perdidas;
  // e a mesma decisão em duas comunicações conta uma vez.
  pubs = [...[9, 8, 7, 6, 5, 4, 3].map(id => ({ id, data: `2026-12-${10 + id}`, documento: 'Despacho', orgao: '1ª Vara', texto: id === 8 ? 'Despacho 9' : `Despacho ${id}` })).map(x => (x.id === 8 ? { ...x, data: '2026-12-19' } : x)), ...pubs]
  ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 1)
  const varias = ctx.servico.obterMonitorado('op1', m.id).novidades[0].movimentos
  assert.deepEqual(varias.map(x => x.texto), ['Despacho 9', 'Despacho 7', 'Despacho 6', 'Despacho 5', 'Mais 2 publicação(ões) nova(s) no diário, sem o texto guardado aqui: consultar o processo.'])
  ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 0, 'as avisadas sem texto não voltam')
  // Diário no limite: uma chamada só no ciclo, mesmo com mais de um acompanhado.
  ctx.servico.incluirMonitoramento('op1', aut.id, { numeros: [OUTRO] })
  await ctx.servico.verificarMonitoramento('sistema')
  falha = 'limite_fornecedor'; chamadasDjen = 0
  ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
  assert.deepEqual([v.verificados, v.falhasPublicacoes, chamadasDjen], [2, 1, 1])
  falha = null
  ctx.avancarDias(8); await ctx.servico.verificarMonitoramento('sistema')
  // Acompanhamento que já existia antes de as publicações serem ligadas: a primeira leitura é só linha de base.
  const estado = ctx.db.prepare('select estado from monitorados where id = ?').get(m.id).estado
  const { decifrarJson, cifrarJson } = require('../src/cripto')
  const { comPublicacoes, chavesPub, ...antigo } = decifrarJson(ctx.config.chaveCifra, estado, `monitorado:${m.id}:estado`)
  ctx.db.prepare('update monitorados set estado = ? where id = ?').run(cifrarJson(ctx.config.chaveCifra, { ...antigo, chaves: antigo.chaves.filter(k => !k.startsWith('pub|') && !k.startsWith('p2|')) }, `monitorado:${m.id}:estado`), m.id)
  ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
  assert.equal(v.comNovidade, 0)
})

test('identidade (rodada 2): confirmado em outra análise barra o descarte; outras análises ficam com rastro; declarados', async () => {
  const dj = datajudFalso()
  let lista = [
    { numeroCnj: POR_NOME.replace(/\D/g, ''), polo: 'Autor', classe: 'Procedimento', situacao: 'Ativo', identificadoPor: 'nome' },
    { numeroCnj: OUTRO, polo: 'Réu', classe: 'Cobrança', situacao: 'Ativo', identificadoPor: 'nome' },
  ]
  let falhaJudicial = false
  const judicial = { nome: 'fixo', consultar: async () => { if (falhaJudicial) throw new ErroFonte('http_500'); return { dados: { completo: true, processos: lista }, custoCentavos: 0 } } }
  const ctx = montar({ datajud: dj, fornecedores: { judicial } })
  const analisar = async autId => { const x = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: autId, fontes: ['judicial'] }); await ctx.servico.aguardarSegundoPlano(); return x }
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  // Segunda autorização declara o processo (com máscara; o fornecedor devolve sem): não duplica.
  const STF = cnj('0000001', '2024', '1', '00', '0000')
  const aut2 = ctx.servico.registrarAutorizacao('op1', autorizacaoValida({ processosDeclarados: [POR_NOME, STF] }))
  assert.deepEqual(aut2.processosDeclarados, [POR_NOME, STF], 'tribunal fora do DataJud pode ser declarado')
  const a = await analisar(aut.id)
  const b = await analisar(aut2.id)
  assert.equal(b.resumo.judicial.quantidade, 3, 'declarado achado pelo nome não entra duas vezes; o do STF entra pela declaração')
  assert.deepEqual(b.alertas.filter(x => x.codigo === 'declarado_nao_encontrado').length, 1)

  const decidir = (analiseId, decisoes, op = 'op2') => ctx.servico.decidirIdentidade(op, analiseId, { nota: 'Conferência de identidade', decisoes })
  // Em A o processo não tem sinal; em B está declarado: descartar por A é recusado e nada muda.
  assert.throws(() => decidir(a.id, [{ numero: POR_NOME, decisao: 'homonimo' }]), e => e.codigo === 'identidade_confirmada')
  // Conferido em B por uma pessoa: descartar por A também é recusado.
  decidir(b.id, [{ numero: OUTRO, decisao: 'titular' }])
  assert.throws(() => decidir(a.id, [{ numero: OUTRO, decisao: 'homonimo' }], 'op3'), e => e.codigo === 'identidade_confirmada')
  assert.equal(ctx.servico.obterAnalise('op1', b.id).resumo.judicial.quantidade, 3)
  // Desfeita a confirmação, o descarte por A alcança B com rastro próprio.
  decidir(b.id, [{ numero: OUTRO, decisao: 'pendente' }])
  ctx.servico.revisarAnalise('op2', b.id, { decisao: 'conferida', nota: 'ok' })
  decidir(a.id, [{ numero: OUTRO, decisao: 'homonimo' }], 'op3')
  const depois = ctx.servico.obterAnalise('op1', b.id)
  assert.equal(depois.resumo.judicial.quantidade, 2)
  assert.equal(depois.revisao.situacao, 'pendente', 'a outra análise também volta a pendente')
  assert.equal(depois.decisoesIdentidade.at(-1).itens[0].decididoEmOutraAnalise, true)
  assert.equal(ctx.db.prepare("select count(*) n from auditoria where acao = 'analise.identidade_decidida' and alvo = ?").get(b.id).n, 3)

  // Lembrança de descarte não esconde processo que depois vem pelo CPF, e é apagada.
  lista = [{ numeroCnj: OUTRO, polo: 'Réu', classe: 'Cobrança', situacao: 'Ativo', identificadoPor: 'cpf' }]
  const c = await analisar(aut.id)
  assert.equal(c.resumo.judicial.quantidade, 1)
  assert.equal(c.homonimosDescartados, undefined)
  assert.equal(ctx.db.prepare('select count(*) n from homonimos_descartados').get().n, 0)

  // Fonte judicial fora: os declarados não foram analisados, e isso aparece.
  falhaJudicial = true
  const d = await analisar(aut2.id)
  assert.ok(d.alertas.some(x => x.codigo === 'declarados_nao_analisados'))

  // Número com nome de propriedade interna não derruba a análise nem a deixa presa.
  falhaJudicial = false
  lista = [{ numeroCnj: 'constructor', polo: 'Réu', situacao: 'Ativo', identificadoPor: 'nome' }]
  const e = await analisar(aut.id)
  assert.equal(e.situacao, 'concluida')
  assert.equal(e.resumo.judicial.reu[0].revisarIdentidade, true)

  // Revogação com eliminação, sem outra autorização vigente: a lembrança sai junto.
  lista = [{ numeroCnj: OUTRO, polo: 'Réu', classe: 'Cobrança', situacao: 'Ativo', identificadoPor: 'nome' }, { numeroCnj: POR_CPF, polo: 'Réu', situacao: 'Ativo', identificadoPor: 'nome' }]
  const f = await analisar(aut.id)
  assert.throws(() => decidir(f.id, [{ numero: OUTRO, decisao: 'homonimo' }]), x => x.codigo === 'identidade_confirmada', 'uma análise anterior achou este pelo CPF')
  decidir(f.id, [{ numero: POR_CPF, decisao: 'homonimo' }])
  assert.equal(ctx.db.prepare('select count(*) n from homonimos_descartados').get().n, 1)
  ctx.servico.revogarAutorizacao('admin', aut.id, { eliminarAnalises: true })
  assert.equal(ctx.db.prepare('select count(*) n from homonimos_descartados').get().n, 1, 'ainda há a outra autorização do titular')
  ctx.servico.revogarAutorizacao('admin', aut2.id, { eliminarAnalises: true })
  assert.equal(ctx.db.prepare('select count(*) n from homonimos_descartados').get().n, 0)
})

test('andamentos (rodada 2): quem nunca foi consultado vem antes de quem falhou; três erros seguidos encerram a rodada', async () => {
  const dj = datajudFalso()
  const numeros = Array.from({ length: 5 }, (_, i) => cnj(String(5002000 + i), '2025', '8', '19', '0001'))
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: numeros.map(n => ({ numeroCnj: n, polo: 'Réu', situacao: 'Ativo', identificadoPor: 'cpf' })) }, custoCentavos: 0 }) }
  const original = dj.consultar
  const ruins = new Set(numeros.slice(0, 3))
  dj.consultar = async n => { if (ruins.has(n.formatado)) throw new ErroFonte('http_500'); return original(n) }
  const ctx = montar({ datajud: dj, env: { ANDAMENTOS_MAX_POR_ANALISE: '3' }, fornecedores: { judicial } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await ctx.servico.aguardarSegundoPlano()
  let c = ctx.servico.obterAnalise('op1', a.id)
  assert.deepEqual([c.andamentos.resumo.falhas, c.andamentos.resumo.naoConsultados], [3, 2])
  ctx.servico.atualizarAndamentos('op1', a.id)
  await ctx.servico.aguardarSegundoPlano()
  c = ctx.servico.obterAnalise('op1', a.id)
  assert.equal(c.andamentos.resumo.naoConsultados, 0, 'os dois que faltavam foram consultados antes de repetir os que falham')
  assert.equal(c.andamentos.situacao, 'parcial')
})

test('identidade (rodada 3): descarte sem conferência só com declaração explícita; lote não apaga o histórico da outra análise; acesso do titular', async () => {
  const dj = datajudFalso()
  const N = i => cnj(String(5003000 + i), '2025', '8', '19', '0001')
  const lista = [1, 2, 3].map(i => ({ numeroCnj: N(i), polo: 'Réu', classe: 'Cobrança', situacao: 'Ativo', identificadoPor: 'nome' }))
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: lista }, custoCentavos: 0 }) }
  let djenFora = true
  const djen = { publicacoesDoProcesso: async () => { if (djenFora) throw new ErroFonte('http_503')
    return { total: 1, partes: [], advogados: [], cpfNoTexto: null, outroCpfJuntoAoNome: false, chaves: ['p2|1'], publicacoes: [{ chave: 'p2|1', data: '2026-12-01', documento: 'Despacho', orgao: '1ª Vara', texto: 'Penhora dos bens de TERCEIRO SIGILOSO.' }] } } }
  const fsN = require('node:fs'), pathN = require('node:path')
  const pastaRel = fsN.mkdtempSync(pathN.join(require('node:os').tmpdir(), 'credores-rel-'))
  const ctx = montar({ datajud: dj, djen, env: { PUBLICACOES_DJEN: 'ativado', RELATORIOS_DIR: pastaRel }, fornecedores: { judicial } })
  const analisar = async autId => { const x = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: autId, fontes: ['judicial'] }); await ctx.servico.aguardarSegundoPlano(); return x }
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await analisar(aut.id)
  const b = await analisar(aut.id)
  // Relatório salvo em claro antes do descarte: sai do disco junto com o processo do homônimo.
  for (const x of [a, b]) fsN.writeFileSync(pathN.join(pastaRel, `analise-${x.id}.html`), 'relatório antigo')
  ctx.servico.decidirIdentidade('op2', b.id, { nota: 'histórico que não pode sumir', decisoes: [{ numero: N(3), decisao: 'titular' }] })
  ctx.servico.decidirIdentidade('op2', b.id, { nota: 'desfaço', decisoes: [{ numero: N(3), decisao: 'pendente' }] })

  // O diário não leu os processos: descartar exige assumir isso por escrito, e fica na auditoria.
  const decidir = decisoes => ctx.servico.decidirIdentidade('op2', a.id, { nota: 'Lote', decisoes })
  assert.throws(() => decidir([{ numero: N(1), decisao: 'homonimo' }]), e => e.codigo === 'conferencia_incompleta')
  assert.throws(() => decidir([{ numero: N(1), decisao: 'titular', semConferencia: true }]), e => e.codigo === 'dados_invalidos')
  const depois = decidir([{ numero: N(1), decisao: 'homonimo', semConferencia: true }, { numero: N(2), decisao: 'homonimo', semConferencia: true }])
  assert.equal(depois.resumo.judicial.quantidade, 1)
  assert.deepEqual(depois.decisoesIdentidade.at(-1).itens.map(i => i.semConferencia), [true, true])
  assert.deepEqual(fsN.readdirSync(pastaRel), [], 'os relatórios das duas análises afetadas foram apagados')
  // Panorama e resumo por processo acompanham o que restou.
  assert.equal(depois.resumo.judicial.panorama.total, 1)
  assert.match(depois.resumo.judicial.panorama.texto, /^1 processo: 1 como réu, 0 como autor; /)
  assert.match(Object.values(depois.andamentos.processos)[0].resumo.texto, /^Cobrança.*O titular é quem está sendo processado \(réu\)/)
  assert.equal(ctx.db.prepare("select count(*) n from auditoria where acao = 'analise.identidade_decidida' and alvo = ? and detalhe like '%semConferencia%'").get(a.id).n, 2)
  // Na outra análise: uma entrada só para o lote, e as decisões anteriores continuam lá.
  const outra = ctx.servico.obterAnalise('op1', b.id)
  assert.deepEqual(outra.decisoesIdentidade.map(d => d.nota), ['histórico que não pode sumir', 'desfaço', 'Lote'])
  assert.equal(outra.decisoesIdentidade.at(-1).itens.length, 2)

  // Acompanhamento de processo não confirmado: o titular não recebe o texto das publicações (pode ser de homônimo).
  djenFora = false
  const [m] = ctx.servico.incluirMonitoramento('op1', aut.id, { numeros: [N(3)] }).incluidos
  await ctx.servico.verificarMonitoramento('sistema')
  djen.publicacoesDoProcesso = async () => ({ total: 2, partes: [], advogados: [], chaves: ['p2|2', 'p2|1'], publicacoes: [{ chave: 'p2|2', data: '2026-12-18', documento: 'Decisão', orgao: '1ª Vara', texto: 'Penhora dos bens de TERCEIRO SIGILOSO, RG 12.345.678-9.' }] })
  ctx.avancarDias(8); await ctx.servico.verificarMonitoramento('sistema')
  assert.ok(JSON.stringify(ctx.servico.obterMonitorado('op1', m.id).novidades).includes('TERCEIRO SIGILOSO'), 'quem opera vê')
  let acesso = ctx.servico.dadosDoTitular('admin', { cpf: CPF })
  assert.equal(acesso.monitorados[0].terceirosOmitidos, true)
  assert.ok(!JSON.stringify(acesso.monitorados).includes('TERCEIRO SIGILOSO'))
  assert.equal(acesso.monitorados[0].novidades[0].movimentos[0].nome, 'Decisão', 'a existência da publicação continua visível')
  // Confirmado na revisão: passa a ir.
  ctx.servico.decidirIdentidade('op2', b.id, { nota: 'É o titular', decisoes: [{ numero: N(3), decisao: 'titular' }] })
  acesso = ctx.servico.dadosDoTitular('admin', { cpf: CPF })
  assert.ok(JSON.stringify(acesso.monitorados).includes('TERCEIRO SIGILOSO'))
  // A análise 'a' ainda tem o processo como não confirmado: as notas livres de quem revisou não vão ao titular.
  const deA = acesso.analises.find(x => x.id === a.id)
  assert.ok(deA.decisoesIdentidade.every(d => d.nota === undefined && d.notaOmitida === true))
  // A confirmação fica no acompanhamento: continua valendo depois que as análises expiram.
  assert.equal(ctx.db.prepare('select confirmado c from monitorados where id = ?').get(m.id).c, 2)
  ctx.db.prepare('delete from analises').run()
  acesso = ctx.servico.dadosDoTitular('admin', { cpf: CPF })
  assert.equal(acesso.analises.length, 0)
  assert.ok(JSON.stringify(acesso.monitorados).includes('TERCEIRO SIGILOSO'))
  fsN.rmSync(pastaRel, { recursive: true, force: true })
})

test('aviso ao sistema de origem: novidade do monitoramento dispara um POST assinado, só com identificadores', async () => {
  const httpN = require('node:http'), cryptoN = require('node:crypto')
  const recebidos = []
  let responder = 200
  const destino = httpN.createServer((req, res) => {
    let corpo = ''
    req.on('data', c => { corpo += c })
    req.on('end', () => { recebidos.push({ cabecalhos: req.headers, corpo }); res.statusCode = responder; res.end() })
  })
  await new Promise(ok => destino.listen(0, '127.0.0.1', ok))
  const url = `http://127.0.0.1:${destino.address().port}/aviso`
  const SEGREDO = 'segredo-de-teste-com-mais-de-32-caracteres'
  const { carregarConfig } = require('../src/config')
  const baseEnv = { MODO: 'demonstracao', CHAVE_CIFRA: cryptoN.randomBytes(32).toString('base64'), CHAVE_HMAC: cryptoN.randomBytes(32).toString('base64'), CHAVES_API_SHA256: 'a'.repeat(64), BANCO: ':memory:' }
  assert.throws(() => carregarConfig({ ...baseEnv, AVISO_URL: 'http://exemplo.invalid/x', AVISO_SEGREDO: SEGREDO }), /HTTPS/)
  assert.throws(() => carregarConfig({ ...baseEnv, AVISO_URL: url, AVISO_SEGREDO: 'curto' }), /AVISO_SEGREDO/)
  try {
    const dj = datajudFalso()
    dj.movimentos.set(POR_CPF, [mov('2025-01-10T10:00:00.000Z', 'Distribuição')])
    const ctx = montar({ datajud: dj, env: { AVISO_URL: url, AVISO_SEGREDO: SEGREDO }, fornecedores: {} })
    const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
    const [m] = ctx.servico.incluirMonitoramento('op1', aut.id, { numeros: [POR_CPF] }).incluidos
    let v = await ctx.servico.verificarMonitoramento('sistema')
    assert.equal(v.aviso, undefined, 'sem novidade, sem aviso')
    assert.equal(recebidos.length, 0)
    dj.movimentos.set(POR_CPF, [mov('2025-03-01T10:00:00.000Z', 'Sentença'), mov('2025-01-10T10:00:00.000Z', 'Distribuição')])
    ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
    assert.equal(v.aviso, 'entregue')
    const { cabecalhos, corpo } = recebidos[0]
    const esperado = cryptoN.createHmac('sha256', SEGREDO).update(`${cabecalhos['x-credores-instante']}.${corpo}`).digest('hex')
    assert.equal(cabecalhos['x-credores-assinatura'], esperado)
    const dados = JSON.parse(corpo)
    assert.equal(dados.evento, 'monitoramento.novidade')
    assert.deepEqual(dados.itens, [{ monitoradoId: m.id, autorizacaoId: aut.id, novos: 1 }])
    assert.ok(!corpo.includes(CPF) && !corpo.includes('Marina') && !corpo.includes(POR_CPF) && !corpo.includes('Sentença'), 'nada de dado pessoal no aviso')
    // Destino fora do ar: a verificação conclui e a falha fica registrada.
    responder = 500
    dj.movimentos.set(POR_CPF, [mov('2025-04-01T10:00:00.000Z', 'Baixa'), ...dj.movimentos.get(POR_CPF)])
    ctx.avancarDias(8); v = await ctx.servico.verificarMonitoramento('sistema')
    assert.deepEqual([v.comNovidade, v.aviso], [1, 'http_500'])
    assert.equal(ctx.db.prepare("select codigo_erro e from chamadas_fornecedor where fonte = 'aviso' order by id desc limit 1").get().e, 'http_500')
  } finally { await new Promise(ok => destino.close(ok)) }
})

test('andamentos: o que falhou é tentado de novo sozinho, um número limitado de vezes', async () => {
  const dj = datajudFalso()
  const N = cnj('5004001', '2025', '8', '19', '0001')
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: [{ numeroCnj: N, polo: 'Réu', situacao: 'Ativo', identificadoPor: 'cpf' }] }, custoCentavos: 0 }) }
  const original = dj.consultar
  let chamadas = 0, falharAte = 1
  dj.consultar = async n => { if (++chamadas <= falharAte) throw new ErroFonte('http_504'); return original(n) }
  const ctx = montar({ datajud: dj, env: { ANDAMENTOS_REPETIR_APOS_MS: '20', ANDAMENTOS_REPETICOES: '2' }, fornecedores: { judicial } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const esperar = async () => { for (let i = 0; i < 20; i++) { await new Promise(r => setTimeout(r, 30)); await ctx.servico.aguardarSegundoPlano() } }
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await esperar()
  assert.equal(ctx.servico.obterAnalise('op1', a.id).andamentos.situacao, 'concluido', 'a segunda tentativa, automática, completou')
  assert.equal(chamadas, 2)
  // Fonte fora do ar de vez: para depois do número configurado de repetições.
  chamadas = 0; falharAte = Infinity
  const b = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await esperar()
  assert.equal(ctx.servico.obterAnalise('op1', b.id).andamentos.situacao, 'parcial')
  assert.equal(chamadas, 3, 'a primeira e duas repetições')
})

test('monitoramento: pedido malformado não trava as verificações seguintes', async () => {
  const dj = datajudFalso()
  dj.movimentos.set(POR_CPF, [mov('2025-01-10T10:00:00.000Z', 'Distribuição')])
  const ctx = montar({ datajud: dj, fornecedores: {} })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  ctx.servico.incluirMonitoramento('op1', aut.id, { numeros: [POR_CPF] })
  const v = await ctx.servico.verificarMonitoramento('sistema', { limite: { toString: 1 } })
  assert.equal(v.verificados, 1)
  assert.equal((await ctx.servico.verificarMonitoramento('sistema')).verificados, 0)
})

test('panorama: conta processos e não linhas; identidade a conferir vale sem andamentos; desfecho de não confirmado fica fora do lado', async () => {
  const dj = datajudFalso()
  const N = i => cnj(String(5005000 + i), '2025', '8', '19', '0001')
  const lista = [
    { numeroCnj: N(1), polo: 'Réu', situacao: 'Ativo', identificadoPor: 'cpf' }, { numeroCnj: N(1), polo: 'Autor', situacao: 'Ativo', identificadoPor: 'cpf' },
    { numeroCnj: N(2), polo: 'Autor', situacao: 'Ativo', identificadoPor: 'cpf' }, { numeroCnj: N(2).replace(/\D/g, ''), polo: 'Autor', situacao: 'Ativo', identificadoPor: 'cpf' },
    { numeroCnj: N(3), polo: 'Terceiro interessado', situacao: 'Ativo', identificadoPor: 'cpf' },
    { numeroCnj: N(4), polo: 'Autor', situacao: 'Ativo', identificadoPor: 'nome' }, { numeroCnj: N(5), polo: 'Autor', situacao: 'Ativo', identificadoPor: 'nome' },
  ]
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: lista }, custoCentavos: 0 }) }
  const djen = { publicacoesDoProcesso: async () => ({ total: 1, partes: [], advogados: [], cpfNoTexto: null, outroCpfJuntoAoNome: false, chaves: ['p2|1'], publicacoes: [], desfecho: { tipo: 'improcedente', data: '2026-01-10', documento: 'Sentença', trecho: 'JULGO IMPROCEDENTE o pedido.' } }) }
  // Teto de 4: o quinto processo fica sem andamentos e ainda assim conta como identidade a conferir.
  const ctx = montar({ datajud: dj, djen, env: { PUBLICACOES_DJEN: 'ativado', ANDAMENTOS_MAX_POR_ANALISE: '4', ANDAMENTOS_REPETICOES: '0' }, fornecedores: { judicial } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await ctx.servico.aguardarSegundoPlano()
  const p = ctx.servico.obterAnalise('op1', a.id).resumo.judicial.panorama
  assert.deepEqual([p.total, p.comoReu, p.comoAutor, p.emOutraPosicao, p.identidadeAConferir], [5, 1, 4, 1, 2])
  // Improcedência em processo do titular como autor conta contra; no mesmo processo como autor e réu, não se afirma lado; não confirmado fica fora.
  assert.deepEqual([p.contraOTitular, p.aFavorDoTitular], [1, 0])
  assert.ok(p.desfechosEmNaoConfirmados >= 1)
  // No acesso do titular, havendo processo não confirmado, o panorama não vai.
  assert.equal(ctx.servico.dadosDoTitular('admin', { cpf: CPF }).analises[0].resumo.judicial.panorama, undefined)
})

test('andamentos: a repetição automática não busca o que ficou fora do teto nem atropela o pedido manual', async () => {
  const dj = datajudFalso()
  const N = i => cnj(String(5006000 + i), '2025', '8', '19', '0001')
  const lista = [1, 2, 3, 4, 5, 6].map(i => ({ numeroCnj: N(i), polo: 'Réu', situacao: 'Ativo', identificadoPor: 'cpf' }))
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: lista }, custoCentavos: 0 }) }
  const original = dj.consultar
  let chamadas = 0, falhar = false
  dj.consultar = async n => { chamadas++; if (falhar) throw new ErroFonte('http_504'); return original(n) }
  const ctx = montar({ datajud: dj, env: { ANDAMENTOS_MAX_POR_ANALISE: '2', ANDAMENTOS_REPETIR_APOS_MS: '20', ANDAMENTOS_REPETICOES: '2' }, fornecedores: { judicial } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const esperar = async () => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, 30)); await ctx.servico.aguardarSegundoPlano() } }
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await esperar()
  assert.equal(chamadas, 2, 'sem falha, o teto por rodada vale: nada é repetido sozinho')
  assert.equal(ctx.servico.obterAnalise('op1', a.id).andamentos.resumo.naoConsultados, 4)
  // Com falha: a repetição refaz só os dois que falharam; o pedido manual cancela a espera pendente.
  falhar = true; chamadas = 0
  const b = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await ctx.servico.aguardarSegundoPlano()
  falhar = false
  ctx.servico.atualizarAndamentos('op1', b.id)
  await esperar()
  const fim = ctx.servico.obterAnalise('op1', b.id).andamentos
  assert.equal(fim.resumo.falhas, 0, 'a consulta manual bem-sucedida não foi sobrescrita')
  assert.equal(chamadas, 6, 'duas que falharam, duas do pedido manual (nunca consultados primeiro) e a repetição só das duas que tinham falhado')
  assert.equal(fim.resumo.naoConsultados, 2, 'o que ficou fora do teto não foi buscado sozinho')
  ctx.servico.encerrar()
})

test('andamentos: depois de um reinício, o que tinha falhado volta para a repetição automática', async () => {
  const dj = datajudFalso()
  const N = cnj('5007001', '2025', '8', '19', '0001')
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: [{ numeroCnj: N, polo: 'Réu', situacao: 'Ativo', identificadoPor: 'cpf' }] }, custoCentavos: 0 }) }
  const original = dj.consultar
  let falhar = true
  dj.consultar = async n => { if (falhar) throw new ErroFonte('http_504'); return original(n) }
  const ctx = montar({ datajud: dj, env: { ANDAMENTOS_REPETIR_APOS_MS: '20', ANDAMENTOS_REPETICOES: '1' }, fornecedores: { judicial } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await ctx.servico.aguardarSegundoPlano()
  ctx.servico.encerrar() // como no desligamento: as esperas em memória se perdem
  await new Promise(r => setTimeout(r, 60))
  assert.equal(ctx.servico.obterAnalise('op1', a.id).andamentos.resumo.falhas, 1)
  falhar = false
  assert.equal(ctx.servico.retomarAndamentos(), 1)
  for (let i = 0; i < 6; i++) { await new Promise(r => setTimeout(r, 30)); await ctx.servico.aguardarSegundoPlano() }
  assert.equal(ctx.servico.obterAnalise('op1', a.id).andamentos.situacao, 'concluido')
  ctx.servico.encerrar()
})

test('acesso do titular: nota de revisão e panorama não vão com processo não confirmado fora dos andamentos; entradas malformadas', async () => {
  const dj = datajudFalso()
  const N = i => cnj(String(5008000 + i), '2025', '8', '19', '0001')
  const lista = [{ numeroCnj: N(1), polo: 'Réu', situacao: 'Ativo', identificadoPor: 'cpf' }, { numeroCnj: N(2), polo: 'Réu', situacao: 'Ativo', identificadoPor: 'nome' }]
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: lista }, custoCentavos: 0 }) }
  // Teto de 1: só o processo achado pelo CPF ganha andamentos; o achado pelo nome fica fora deles.
  const ctx = montar({ datajud: dj, env: { ANDAMENTOS_MAX_POR_ANALISE: '1', ANDAMENTOS_REPETICOES: '0' }, fornecedores: { judicial } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const a = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] })
  await ctx.servico.aguardarSegundoPlano()
  ctx.servico.revisarAnalise('op2', a.id, { decisao: 'contestada', nota: 'O processo de JOAO TERCEIRO contra BANCO UM parece de homônimo' })
  const acesso = ctx.servico.dadosDoTitular('admin', { cpf: CPF })
  assert.ok(!JSON.stringify(acesso).includes('JOAO TERCEIRO'))
  assert.equal(acesso.analises[0].revisao.notaOmitida, true)
  assert.equal(acesso.analises[0].resumo.judicial.panorama, undefined)
  // Objeto no lugar de texto responde erro de validação, não 500.
  assert.throws(() => ctx.servico.decidirIdentidade('op2', a.id, { nota: 'x', decisoes: [{ numero: { toString: null }, decisao: 'titular' }] }), e => e instanceof Error && e.status !== undefined && e.status < 500)
  const inc = ctx.servico.incluirMonitoramento('op1', aut.id, { numeros: [{ toString: null }] })
  assert.equal(inc.recusados.length, 1)
})

test('acompanhamento: a marca de confirmado pode ser desfeita depois que a análise que confirmou expirou', async () => {
  const dj = datajudFalso()
  const N = cnj('5009001', '2025', '8', '19', '0001')
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: [{ numeroCnj: N, polo: 'Réu', situacao: 'Ativo', identificadoPor: 'nome' }] }, custoCentavos: 0 }) }
  const ctx = montar({ datajud: dj, env: { ANDAMENTOS_REPETICOES: '0' }, fornecedores: { judicial } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const analisar = async () => { const x = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] }); await ctx.servico.aguardarSegundoPlano(); return x }
  const a = await analisar()
  const [m] = ctx.servico.incluirMonitoramento('op1', aut.id, { numeros: [N] }).incluidos
  const marca = () => ctx.db.prepare('select confirmado c from monitorados where id = ?').get(m.id).c
  ctx.servico.decidirIdentidade('op2', a.id, { nota: 'É o titular', decisoes: [{ numero: N, decisao: 'titular' }] })
  assert.equal(marca(), 2)
  ctx.db.prepare('delete from analises').run() // como no expurgo, 30 dias depois
  const b = await analisar()
  assert.equal(marca(), 2, 'a análise nova não confirma nem desfaz sozinha')
  ctx.servico.decidirIdentidade('op2', b.id, { nota: 'Confirmação antiga não se sustenta', decisoes: [{ numero: N, decisao: 'pendente' }] })
  assert.equal(marca(), 0)
  assert.throws(() => ctx.servico.decidirIdentidade('op2', b.id, { nota: 'de novo', decisoes: [{ numero: N, decisao: 'pendente' }] }), e => e.codigo === 'sem_decisao')
})

test('acompanhamento: marca que veio do CPF não se desfaz nem deixa descartar; autorização encerrada no meio não vira falha', async () => {
  const dj = datajudFalso()
  const N = cnj('5009002', '2025', '8', '19', '0001')
  let por = 'cpf'
  const judicial = { nome: 'fixo', consultar: async () => ({ dados: { completo: true, processos: [{ numeroCnj: N, polo: 'Réu', situacao: 'Ativo', identificadoPor: por }] }, custoCentavos: 0 }) }
  const ctx = montar({ datajud: dj, env: { ANDAMENTOS_REPETICOES: '0' }, fornecedores: { judicial } })
  const aut = ctx.servico.registrarAutorizacao('op1', autorizacaoValida())
  const analisar = async () => { const x = await ctx.servico.executarAnalise('op1', { idOperacao: idOp(), autorizacaoId: aut.id, fontes: ['judicial'] }); await ctx.servico.aguardarSegundoPlano(); return x }
  await analisar()
  const [m] = ctx.servico.incluirMonitoramento('op1', aut.id, { numeros: [N] }).incluidos
  const marca = () => ctx.db.prepare('select confirmado c from monitorados where id = ?').get(m.id)?.c
  assert.equal(marca(), 1)
  ctx.db.prepare('delete from analises').run()
  por = 'nome'
  const b = await analisar()
  assert.throws(() => ctx.servico.decidirIdentidade('op2', b.id, { nota: 'tentativa', decisoes: [{ numero: N, decisao: 'pendente' }] }), e => e.codigo === 'sem_decisao')
  assert.throws(() => ctx.servico.decidirIdentidade('op2', b.id, { nota: 'tentativa', semConferencia: true, decisoes: [{ numero: N, decisao: 'homonimo' }] }), e => e.codigo === 'identidade_confirmada')
  assert.equal(marca(), 1)
})
