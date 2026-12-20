'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const { normalizarCpf, mascararCpf, normalizarNome } = require('../src/cpf')
const { cifrarJson, decifrarJson, chaveApiValida, sha256 } = require('../src/cripto')
const { consolidar } = require('../src/consolidar')
const { carregarConfig } = require('../src/config')
const { calcular } = require('../scripts/custos')
const { validarResposta } = require('../src/fornecedores/contrato')

test('CPF: valida dígitos, rejeita repetidos e máscara esconde início e fim', () => {
  assert.equal(normalizarCpf('529.982.247-25'), '52998224725')
  assert.equal(normalizarCpf('529.982.247-26'), null)
  assert.equal(normalizarCpf('111.111.111-11'), null)
  assert.equal(normalizarCpf('123'), null)
  assert.equal(mascararCpf('52998224725'), '***.982.247-**')
  assert.equal(normalizarNome('  Márina  exemplo '), 'MARINA EXEMPLO')
})

test('cifra: abre com o mesmo contexto e falha se o contexto ou o conteúdo mudar', () => {
  const chave = crypto.randomBytes(32)
  const blob = cifrarJson(chave, { a: 1 }, 'analise:1')
  assert.deepEqual(decifrarJson(chave, blob, 'analise:1'), { a: 1 })
  assert.throws(() => decifrarJson(chave, blob, 'analise:2'))
  const adulterado = Buffer.from(blob); adulterado[adulterado.length - 1] ^= 1
  assert.throws(() => decifrarJson(chave, adulterado, 'analise:1'))
})

test('chave de API: aceita só a chave cujo hash está configurado', () => {
  const hashes = [sha256('certa')]
  assert.equal(chaveApiValida('certa', hashes), true)
  assert.equal(chaveApiValida('errada', hashes), false)
  assert.equal(chaveApiValida('', hashes), false)
})

test('config: simulado é recusado em produção e chaves são obrigatórias', () => {
  const base = { CHAVE_CIFRA: crypto.randomBytes(32).toString('base64'), CHAVE_HMAC: crypto.randomBytes(32).toString('base64'), CHAVES_API_SHA256: 'a'.repeat(64) }
  assert.throws(() => carregarConfig({ ...base, FONTE_CADASTRO: 'simulado' }), /só é aceito com MODO=demonstracao/)
  assert.throws(() => carregarConfig({ ...base, CHAVE_CIFRA: '' }), /CHAVE_CIFRA/)
  assert.throws(() => carregarConfig({ ...base, FONTE_JUDICIAL: '../x' }), /não encontrado/)
  assert.deepEqual(Object.values(carregarConfig(base).fontes), ['desativada', 'desativada', 'desativada', 'desativada', 'desativada'])
})

test('contrato: resposta fora do formato vira falha da fonte', () => {
  assert.throws(() => validarResposta('financeiro', { dados: { registros: [{ credor: 'X', data: '2026-01-01', valorCentavos: 1.5 }] } }, 1000), /resposta_invalida/)
  assert.throws(() => validarResposta('cadastro', { dados: { nome: 'A', nascimento: '14/05/1987', situacao: 'Regular' } }, 1000), /resposta_invalida/)
  assert.throws(() => validarResposta('criminal', { dados: { resultado: 'nada_consta', abrangencia: 'PF', emitidaEm: '2026-01-01' }, documentos: [{ tipo: 'application/x-msdownload', nome: 'a.exe', conteudo: Buffer.from('x') }] }, 1000), /documento_invalido/)
})

test('consolidar: soma só registros únicos com valor conhecido e sinaliza revisão', () => {
  const ok = dados => ({ situacao: 'ok', dados })
  const { resumo, alertas } = consolidar({
    cadastro: ok({ nome: 'Marina Exemplo', nascimento: '1987-05-14', situacao: 'Suspensa' }),
    financeiro: ok({ registros: [
      { id: 'A', credor: 'Banco', data: '2026-01-01', valorCentavos: 100 },
      { id: 'A', credor: 'Banco', data: '2026-01-01', valorCentavos: 100 },
      { id: 'B', credor: 'Loja', data: '2026-01-02', valorCentavos: null },
      { credor: 'Outra', data: '2026-01-03', valorCentavos: 50 },
    ] }),
    judicial: ok({ completo: false, processos: [
      { numeroCnj: '1', polo: 'Autor', parteNome: 'MARINA EXEMPLO' },
      { numeroCnj: '1', polo: 'Autor', parteNome: 'MARINA EXEMPLO' },
      { numeroCnj: '2', polo: 'Polo passivo', parteNome: 'Marina Exemplo Souza' },
      { numeroCnj: '3', polo: 'Terceiro interessado' },
    ] }),
    criminal: { situacao: 'falha', erro: 'tempo_esgotado' },
  }, 'Marina Exemplo')
  assert.deepEqual(resumo.financeiro, { totalCentavos: 150, registrosUnicos: 3, duplicadosRemovidos: 1, semValor: 1, totalParcial: true })
  assert.equal(resumo.judicial.autor.length, 1)
  assert.equal(resumo.judicial.reu.length, 1)
  assert.equal(resumo.judicial.reu[0].revisarIdentidade, true)
  assert.equal(resumo.judicial.outros.length, 1)
  const codigos = alertas.map(a => a.codigo)
  for (const c of ['consulta_falhou', 'situacao_cpf', 'duplicados', 'total_parcial', 'sem_identificador', 'cobertura_parcial', 'possivel_homonimo', 'processo_nao_e_condenacao']) {
    assert.ok(codigos.includes(c), `faltou alerta ${c}`)
  }
  assert.ok(!codigos.includes('nome_divergente'))
})

test('custos: recusa preços vazios e calcula franquia, mínimo e excedente', () => {
  const modelo = require('../docs/precos.modelo.json')
  assert.throws(() => calcular(modelo), /Preencha/)
  const precos = {
    volumesMensais: [30, 50],
    fornecedores: { cadastro: { precoPorChamada: 1, franquiaChamadas: 10, minimoMensal: 25 } },
    jusfy: { basico: { mensalidade: 100, creditos: 240, creditosPorAnalise: 6, precoCreditoExcedente: 2 } },
  }
  const [trinta, cinquenta] = calcular(precos)
  assert.equal(trinta.total, 25)            // 20 cobradas < mínimo 25
  assert.equal(cinquenta.total, 40)         // 40 cobradas
  assert.equal(trinta.jusfy.basico.custo, 100)
  assert.equal(cinquenta.jusfy.basico.custo, 100 + 60 * 2)
})

test('backup: cópia consistente, legível como SQLite, e limpeza das cópias antigas', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
  const { DatabaseSync } = require('node:sqlite')
  const { fazerBackup } = require('../scripts/backup')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'credores-bk-'))
  try {
    const banco = path.join(dir, 'dados', 'c.db')
    fs.mkdirSync(path.dirname(banco))
    const db = new DatabaseSync(banco); db.exec('create table t (x); insert into t values (42)'); db.close()
    const env = { BANCO: banco, BACKUP_DIR: path.join(dir, 'bk'), BACKUP_MANTER_DIAS: '90', RETENCAO_ANALISE_DIAS: '30' }
    const antigo = path.join(dir, 'bk', 'credores-20200101-000000.db')
    fs.mkdirSync(path.dirname(antigo)); fs.writeFileSync(antigo, 'x'); fs.utimesSync(antigo, new Date('2020-01-01'), new Date('2020-01-01'))
    const r = fazerBackup(env)
    assert.equal(r.manterDias, 30, 'nunca guarda além da retenção das análises')
    assert.equal(r.apagados, 1)
    assert.ok(!fs.existsSync(antigo))
    const copia = new DatabaseSync(r.destino); assert.equal(copia.prepare('select x from t').get().x, 42); copia.close()
    assert.equal(fs.statSync(r.destino).mode & 0o777, 0o600)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('consolidar: nome de duas palavras na busca pelo nome gera alerta de nome curto', () => {
  const { consolidar } = require('../src/consolidar')
  const fontes = nome => ({ judicial: { situacao: 'ok', dados: { completo: true, processos: [{ numeroCnj: '0001234-38.2025.8.19.0001', polo: 'Autor', situacao: 'Ativo', identificadoPor: nome }] } } })
  const tem = (f, n) => consolidar(f, n).alertas.some(a => a.codigo === 'nome_curto')
  assert.ok(tem(fontes('nome'), 'José da Silva'))
  assert.ok(!tem(fontes('nome'), 'José Carlos da Silva'))
  assert.ok(!tem(fontes('cpf'), 'José da Silva'), 'sem busca pelo nome não há o que alertar')
})

test('relatório: texto de terceiros sai escapado; processos, identidade e publicações aparecem', () => {
  const { relatorioHtml } = require('../src/relatorio')
  const N = '0001234-38.2025.8.19.0001'
  const html = relatorioHtml({
    id: 'a1', titular: { nome: 'Marina <b>Exemplo</b>', cpfMascarado: '***.982.247-**' }, situacao: 'concluida', executadaPor: 'op1',
    criadaEm: '2026-12-20T10:00:00.000Z', concluidaEm: '2026-12-20T10:00:05.000Z', expiraEm: '2027-01-19T10:00:00.000Z',
    revisao: { situacao: 'pendente' }, alertas: [{ fonte: 'judicial', codigo: 'x', mensagem: 'Conferir <img src=x onerror=alert(1)>' }],
    decisoesIdentidade: [{ em: '2026-12-20T11:00:00.000Z', por: 'op2', nota: 'Não é <i>ele</i>', itens: [{ decisao: 'homonimo', conclusaoAnterior: 'sem_sinal' }, { decisao: 'titular', numero: N }] }],
    revisaoAnterior: { situacao: 'conferida', por: 'op2', em: '2026-12-20T10:30:00.000Z', nota: 'ok' },
    fontes: { judicial: { situacao: 'ok' }, criminal: { situacao: 'falha', erro: 'tempo_esgotado' } },
    resumo: { judicial: { completo: false, quantidade: 1, autor: [], outros: [], reu: [{ numeroCnj: N, tribunal: 'TJRJ', polo: 'Réu', classe: 'Execução', identificadoPor: 'nome', revisarIdentidade: true }],
      cobertura: [{ tribunal: 'TJRJ', meio: 'nome', situacao: 'ok', quantidade: 1 }, { tribunal: 'TRT1', meio: 'certidao', situacao: 'ok', certidao: { consta: false } }] } },
    andamentos: { situacao: 'concluido', processos: { [N]: { situacao: 'ativo', assuntos: ['Cobrança'], ajuizadoEm: '2025-03-01', ultimoMovimento: { data: '2026-12-01T10:00:00.000Z', nome: 'Sentença' },
      partes: [{ nome: 'BANCO "X" S.A.', polo: 'Autor' }], identidade: { conclusao: 'homonimo_provavel', sinais: ['outro_cpf_junto_ao_nome'] },
      totalPublicacoes: 3, publicacoes: [{ data: '2026-12-01', documento: 'Sentença', texto: 'JULGO </pre><script>alert(1)</script> PROCEDENTE', cortado: true }] } } },
  })
  assert.ok(!/<script|<img|<b>Exemplo|<i>ele/.test(html), 'nada de terceiros vira marcação')
  for (const trecho of [N, 'Provável homônimo', 'CPF de outra pessoa junto do nome', 'Ativo', '01/03/2025', 'BANCO &quot;X&quot; S.A.', 'JULGO &lt;/pre&gt;', 'texto cortado', 'certidão negativa', 'Falhou: tempo_esgotado', 'A lista pode estar incompleta', 'descartou como homônimo; confirmou ' + N, 'foi reaberta']) {
    assert.ok(html.includes(trecho), `faltou: ${trecho}`)
  }
  // Cada fonte mostra o que devolveu, com o texto de terceiros escapado.
  const comFontes = relatorioHtml({ id: 'a4', titular: {}, situacao: 'concluida', revisao: {}, alertas: [],
    fontes: {
      cadastro: { situacao: 'ok', dados: { nome: 'MARINA <b>EXEMPLO</b>', nascimento: '1987-05-14', situacao: 'Regular' } },
      criminal: { situacao: 'ok', dados: { resultado: 'nada_consta', abrangencia: 'Justiça Federal', emitidaEm: '2026-12-20' } },
      financeiro: { situacao: 'ok', dados: { registros: [{ credor: 'Banco <i>X</i>', data: '2026-04-03', valorCentavos: 125050 }, { credor: 'Loja', data: '2026-06-10', valorCentavos: null }] } },
      dividas: { situacao: 'ok', dados: {} },
      judicial: { situacao: 'falha', erro: 'http_500' },
    },
    resumo: { financeiro: { registrosUnicos: 2, totalCentavos: 125050, totalParcial: true },
      dividas: { pgfn: { situacao: 'ok', consta: true, totalCentavos: 523410 }, trabalhista: { situacao: 'falha', erro: 'tempo_esgotado' }, estadualRj: { situacao: 'ok', consta: false } } } })
  for (const trecho of ['MARINA &lt;b&gt;EXEMPLO&lt;/b&gt;', 'nascimento 14/05/1987', 'Nada consta · abrangência: Justiça Federal', 'Banco &lt;i&gt;X&lt;/i&gt;', '1.250,50', 'parcial: há registro sem valor',
    'valor não informado', '(PGFN): CONSTA', '5.234,10', '(CNDT): não respondeu (tempo_esgotado)', 'Estado do RJ: nada consta', 'Falhou: http_500']) assert.ok(comFontes.includes(trecho), trecho)
  assert.ok(!comFontes.includes('<b>EXEMPLO') && !comFontes.includes('<i>X'))
  // Análise não concluída: sem "nenhum alerta" nem tabela de fontes vazia.
  const incompleta = relatorioHtml({ id: 'a2', titular: {}, situacao: 'interrompida', revisao: {} })
  assert.ok(incompleta.includes('não concluída') && !incompleta.includes('Nenhum alerta') && !incompleta.includes('Fontes consultadas'))
  // Número sem máscara no resumo casa com os andamentos (gravados com máscara); valores inesperados não quebram nem viram marcação.
  const semMascara = relatorioHtml({ id: 'a3', titular: {}, situacao: 'concluida', revisao: {}, alertas: [], fontes: {},
    resumo: { judicial: { completo: true, quantidade: 1, autor: [], outros: [], reu: [{ numeroCnj: N.replace(/\D/g, ''), polo: 'Réu' }] } },
    andamentos: { situacao: 'concluido', processos: { [N]: { situacao: 'toString', identidade: { conclusao: 'constructor', sinais: [] }, totalPublicacoes: '<b>9</b>', publicacoes: [{ data: '2026-12-01', texto: 'x' }] } } },
    decisoesIdentidade: [{ em: '2026-12-20T11:00:00.000Z', por: 'op2', nota: 'n' }] })
  assert.ok(!semMascara.includes('ainda não consultada') && !semMascara.includes('<b>9</b>'))
})

test('banco: arquivo criado por versão anterior é migrado ao abrir, sem perder linhas', () => {
  const fsN = require('node:fs'), osN = require('node:os'), pathN = require('node:path')
  const { DatabaseSync } = require('node:sqlite')
  const { abrirBanco: abrir } = require('../src/banco')
  const pasta = fsN.mkdtempSync(pathN.join(osN.tmpdir(), 'credores-migracao-'))
  const arquivo = pathN.join(pasta, 'antigo.db')
  try {
    // Esquema como era antes de: custo por chamada, reexecução, descarte de homônimo e estado cifrado do monitoramento.
    const antigo = new DatabaseSync(arquivo)
    antigo.exec(`
      create table autorizacoes (id text primary key, cpf_hmac text not null, dados blob not null, escopos text not null, concedida_em text not null, valida_ate text not null,
        termo_sha256 text not null, termo_tipo text not null, termo blob not null, registrada_por text not null, registrada_em integer not null, revogada_em integer, revogada_por text);
      create table analises (id text primary key, id_operacao text not null unique, autorizacao_id text not null references autorizacoes(id) on delete cascade, cpf_hmac text not null,
        fontes text not null, situacao text not null, resultado blob, executada_por text not null, criada_em integer not null, concluida_em integer, expira_em integer not null,
        revisao text not null default 'pendente', revisada_por text, revisada_em integer, revisao_nota blob);
      create table monitorados (id text primary key, autorizacao_id text not null references autorizacoes(id) on delete cascade, cpf_hmac text not null, numero_hmac text not null,
        numero blob not null, tribunal text not null, analise_id text, situacao text not null, motivo_encerramento text, encerrado_em integer, criado_por text not null,
        criado_em integer not null, verificado_em integer, ultimo_erro text, total_movimentos integer, ultimo_movimento_em text, ultima_novidade_em integer, estado blob,
        unique (autorizacao_id, numero_hmac));
      create table chamadas_fornecedor (id integer primary key, em integer not null, fonte text not null, fornecedor text not null, situacao text not null, codigo_erro text, duracao_ms integer not null);
      insert into autorizacoes values ('aut1', 'h', x'00', '[]', '2026-01-01', '2027-01-01', 's', 'application/pdf', x'00', 'op', 1, null, null);
      insert into analises (id, id_operacao, autorizacao_id, cpf_hmac, fontes, situacao, executada_por, criada_em, expira_em) values ('an1', 'o1', 'aut1', 'h', '[]', 'concluida', 'op', 1, 2);
      insert into monitorados (id, autorizacao_id, cpf_hmac, numero_hmac, numero, tribunal, situacao, criado_por, criado_em, total_movimentos, ultimo_movimento_em)
        values ('m1', 'aut1', 'h', 'n', x'00', 'TJRJ', 'ativo', 'op', 1, 42, '2026-05-05T10:00:00');
      insert into chamadas_fornecedor (em, fonte, fornecedor, situacao, duracao_ms) values (1, 'judicial', 'x', 'ok', 10);
    `)
    antigo.close()

    for (let vez = 0; vez < 2; vez++) { // abrir duas vezes: a migração não pode falhar na segunda
      const db = abrir(arquivo)
      const colunas = t => db.prepare(`pragma table_info(${t})`).all().map(c => c.name)
      assert.ok(colunas('analises').includes('reexecutada_por'))
      assert.ok(colunas('chamadas_fornecedor').includes('custo_centavos'))
      assert.equal(db.prepare('select count(*) n from homonimos_descartados').get().n, 0)
      assert.equal(db.prepare('select count(*) n from auditoria').get().n, 0)
      // O que ficava em claro no monitoramento é apagado; as linhas continuam.
      assert.deepEqual({ ...db.prepare('select id, total_movimentos, ultimo_movimento_em from monitorados').get() }, { id: 'm1', total_movimentos: null, ultimo_movimento_em: null })
      assert.equal(db.prepare('select reexecutada_por r from analises where id = ?').get('an1').r, null)
      assert.equal(db.prepare('select custo_centavos c from chamadas_fornecedor').get().c, null)
      db.close()
    }
    assert.equal(fsN.statSync(arquivo).mode & 0o777, 0o600)
  } finally { fsN.rmSync(pasta, { recursive: true, force: true }) }
})

test('resumo do processo: quem está de cada lado, situação e desfecho estimado com o trecho que o baseou', () => {
  const { resumirProcessoEmTexto, desfechoDe } = require('../src/resumo-processo')
  const p = { numeroCnj: '5001111-52.2025.8.19.0001', tribunal: 'TJRJ', polo: 'Autor', classe: 'Procedimento do Juizado Especial Cível' }
  const extra = {
    situacao: 'encerrado', assuntos: ['Indenização por Dano Moral', 'Bancários'], orgaoJulgador: '2º Juizado Especial Cível', ajuizadoEm: '2024-03-10T12:00:00.000Z',
    ultimoMovimento: { data: '2025-02-01T10:00:00.000Z', nome: 'Baixa Definitiva' },
    partes: [{ nome: 'MARINA EXEMPLO', polo: 'Autor' }, { nome: 'BANCO UM S.A.', polo: 'Réu' }, { nome: 'Marina  Exemplo', polo: 'Autor' }],
    publicacoes: [{ data: '2025-01-20', documento: 'Despacho', texto: 'Arquivem-se.' },
      { data: '2024-11-12', documento: 'Sentença', texto: 'Vistos. Ante o exposto, JULGO PROCEDENTE o pedido para condenar o réu ao pagamento de R$ 5.000,00 a título de danos morais.' }],
  }
  const r = resumirProcessoEmTexto(p, extra, ['Marina Exemplo'])
  assert.equal(r.texto, 'Procedimento do Juizado Especial Cível sobre Indenização por Dano Moral; Bancários, em 2º Juizado Especial Cível (TJRJ), ajuizado em 03/2024. ' +
    'O titular é quem entrou com a ação (autor); do outro lado: BANCO UM S.A.. O processo está encerrado; último andamento em 01/02/2025: Baixa Definitiva. ' +
    'Desfecho estimado: pedido procedente, em princípio a favor do titular (decisão publicada em 12/11/2024).')
  assert.deepEqual(r.contraparte, ['BANCO UM S.A.'])
  assert.equal(r.desfecho.tipo, 'procedente')
  assert.ok(r.desfecho.trecho.includes('JULGO PROCEDENTE o pedido') && r.desfecho.trecho.includes('R$ 5.000,00'))
  // O mesmo desfecho pesa ao contrário quando o titular é réu.
  assert.equal(resumirProcessoEmTexto({ ...p, polo: 'Réu' }, extra, ['Marina Exemplo']).desfecho.paraOTitular, 'desfavoravel')
  const d = (texto, polo = 'Autor') => desfechoDe([{ data: '2025-01-01', texto }], null, polo)?.tipo
  assert.equal(d('HOMOLOGO, por sentença, o acordo celebrado entre as partes.'), 'acordo')
  assert.equal(d('Homologo a desistência da ação.'), 'desistencia')
  assert.equal(d('JULGO PARCIALMENTE PROCEDENTES os pedidos'), 'procedente_em_parte')
  assert.equal(d('julgo improcedentes os pedidos autorais'), 'improcedente')
  assert.equal(d('JULGO EXTINTA A EXECUÇÃO, na forma do art. 924, II, do CPC.'), 'execucao_extinta')
  assert.equal(d('JULGO EXTINTO o processo, sem resolução do mérito, na forma do art. 485, VI.'), 'extinto_sem_merito')
  assert.equal(d('Intime-se a parte autora para se manifestar em 5 dias.'), undefined)
  // Sem texto publicado, vale o nome do último andamento; sem nada, não inventa desfecho.
  assert.equal(desfechoDe([], { data: '2025-01-01', nome: 'Homologação de Transação' }, 'Réu').base, 'andamento')
  const vazio = resumirProcessoEmTexto({ numeroCnj: 'x', tribunal: 'TRF2', polo: 'Não informado' }, {}, [])
  assert.equal(vazio.desfecho, undefined)
  assert.equal(vazio.texto, 'Processo (TRF2). O titular aparece como "Não informado".')
})

test('contrato: campos opcionais com tipo errado são recusados; o relatório não quebra com objeto no lugar de texto', () => {
  const { validarResposta } = require('../src/fornecedores/contrato')
  const recusa = (fonte, dados) => assert.throws(() => validarResposta(fonte, { dados }, 1e6), e => e.codigo === 'resposta_invalida', JSON.stringify(dados))
  const ruim = { toString: null }
  recusa('cadastro', { nome: 'Marina Exemplo', nascimento: '1990-01-01', situacao: 'Regular', anoObito: ruim })
  recusa('financeiro', { registros: [{ credor: 'Banco Um', data: '2025-01-01', valorCentavos: 100, tipo: ruim }] })
  recusa('judicial', { completo: true, processos: [], cobertura: [{ tribunal: 'TCU', meio: 'certidao', situacao: 'ok', certidao: { consta: true, listas: 'inabilitados' } }] })
  recusa('judicial', { completo: true, processos: [], cobertura: [{ tribunal: 'TJRJ', meio: 'cpf', situacao: 'ok', quantidade: ruim }] })
  const { relatorioHtml } = require('../src/relatorio')
  const html = relatorioHtml({ id: 'x', situacao: 'concluida', fontes: { financeiro: { situacao: 'ok', dados: { registros: [{ credor: 'Banco <b>', data: '2025-01-01', valorCentavos: 100, tipo: ruim }] } } }, resumo: {}, alertas: [] })
  assert.ok(html.includes('Banco &lt;b&gt;'))
})

test('desfecho estimado (rodada 5): negações, incidentes, dois pedidos, citações, recursos e custo', () => {
  const { desfechoDe, resumirProcessoEmTexto } = require('../src/resumo-processo')
  const um = (texto, polo) => { const d = desfechoDe([{ data: '2026-01-10', texto }], null, polo); return d ? `${d.tipo}/${d.paraOTitular}` : null }
  const casos = [
    ['Autor', 'JULGO PROCEDENTE o pedido para condenar o réu ao pagamento.', 'procedente/favoravel'],
    ['Réu', 'JULGO IMPROCEDENTES os pedidos, na forma do art. 487, I, do CPC.', 'improcedente/favoravel'],
    ['Réu', 'JULGO PARCIALMENTE PROCEDENTE o pedido.', 'procedente_em_parte/parcial'],
    ['Réu', 'decide o Juízo julgar PROCEDENTES EM PARTE os pedidos.', 'procedente_em_parte/parcial'],
    ['Autor', 'resolve o Juízo da Vara do Trabalho julgar IMPROCEDENTES os pedidos.', 'improcedente/desfavoravel'],
    ['Autor', 'JULGO PROCEDENTE EM PARTE o pedido. HOMOLOGO, por sentença, o projeto.', 'procedente_em_parte/parcial'],
    ['Autor', 'JULGO IMPROCEDENTE o pedido. Remeto o projeto para homologação pelo Juiz Togado, dispensada nova audiência de conciliação.', 'improcedente/desfavoravel'],
    ['Réu', 'HOMOLOGO, por sentença, para que produza seus efeitos, o acordo celebrado, art. 487, III, b.', 'acordo/indefinido'],
    ['Réu', 'HOMOLOGO a desistência da ação e JULGO EXTINTO o processo, art. 485, VIII.', 'desistencia/indefinido'],
    ['Réu', 'Homologo a desistência do recurso interposto pelo réu.', null],
    ['Autor', 'Homologo a desistência da oitiva da testemunha arrolada.', null],
    ['Autor', 'HOMOLOGO os cálculos apresentados, ante a ausência de acordo entre as partes.', null],
    ['Réu', 'Não havendo acordo, venham os autos conclusos.', null],
    ['Réu', 'designo audiência para tentativa de conciliação e eventual homologação de acordo.', null],
    ['Réu', 'Deixo de homologar o acordo de fls. 120.', null],
    ['Autor', 'NÃO HOMOLOGO a transação noticiada.', null],
    ['Réu', 'JULGO EXTINTA A EXECUÇÃO FISCAL, art. 924, II.', 'execucao_extinta/indefinido'],
    ['Réu', 'EXTINGO a execução, nos termos do art. 924, II.', 'execucao_extinta/indefinido'],
    ['Réu', 'EXTINGO o presente cumprimento de sentença pelo pagamento.', 'execucao_extinta/indefinido'],
    ['Réu', 'Intime-se o exequente, sob pena de extinção, na forma do art. 485, III.', null],
    ['Réu', 'o silêncio importará extinção pelo pagamento (art. 924, II).', null],
    ['Autor', 'promova a citação, sob pena de extinção do processo sem resolução do mérito.', null],
    ['Réu', 'INDEFIRO a petição inicial e JULGO EXTINTO o processo, sem resolução do mérito, art. 485, I.', 'extinto_sem_merito/indefinido'],
    ['Réu', 'DEFIRO a tutela de urgência.', null],
    ['Autor', 'JULGO PROCEDENTES os embargos monitórios e, por consequência, improcedente o pedido monitório.', 'misto/indefinido'],
    ['Autor', 'REJEITO os embargos monitórios e JULGO PROCEDENTE o pedido monitório.', 'procedente/favoravel'],
    ['Autor', 'JULGO IMPROCEDENTE a impugnação ao cumprimento de sentença.', null],
    ['Autor', 'JULGO PROCEDENTES os embargos à execução para extinguir a execução.', null],
    ['Autor', 'JULGO PROCEDENTE a reconvenção e IMPROCEDENTE o pedido inicial.', 'misto/indefinido'],
    ['Autor', 'JULGO IMPROCEDENTE o pedido contraposto e PROCEDENTE o pedido principal.', 'misto/indefinido'],
    ['Autor', 'JULGO PROCEDENTE o pedido de danos materiais e IMPROCEDENTE o de danos morais.', 'misto/indefinido'],
    ['Autor', 'JULGO, com fundamento no art. 487, I, do CPC, PROCEDENTE o pedido.', 'procedente/favoravel'],
    ['Réu', 'ACORDAM os Desembargadores em CONHECER do recurso e NEGAR-LHE PROVIMENTO.', 'recurso_desprovido/indefinido'],
    ['Réu', 'DOU PROVIMENTO ao recurso para reformar a sentença e julgar improcedentes os pedidos.', 'improcedente/favoravel'],
    ['Réu', 'CONHEÇO dos embargos de declaração e, no mérito, REJEITO-OS.', null],
    ['Réu', 'a sentença, que assim dispôs: "JULGO PROCEDENTE o pedido". ACOLHO os embargos para julgar improcedente o pedido.', 'improcedente/favoravel'],
    ['Réu', 'O autor requer seja julgado procedente o pedido. É o relatório. JULGO IMPROCEDENTE o pedido.', 'improcedente/favoravel'],
    ['Réu', 'Nesse sentido: "Sentença que julgou extinto o processo sem resolução do mérito". Declaro saneado o feito.', null],
    ['Réu', 'HOMOLOGO a transac\u0327a\u0303o e JULGO EXTINTA A EXECUC\u0327A\u0303O.', 'acordo/indefinido'],
  ]
  for (const [polo, texto, esperado] of casos) assert.equal(um(texto, polo), esperado, texto)
  // Um despacho posterior que só cita o artigo não toma o lugar da sentença.
  const seq = (pubs, polo = 'Autor') => desfechoDe(pubs.map(([data, texto]) => ({ data, texto })), null, polo)
  assert.equal(seq([['2026-03-01', 'Intime-se, sob pena de extinção, art. 485, III.'], ['2026-01-10', 'JULGO PROCEDENTE o pedido.']]).tipo, 'procedente')
  assert.equal(seq([['2026-03-01', 'Indefiro o pedido de homologação do acordo.'], ['2026-01-10', 'JULGO IMPROCEDENTE o pedido.']]).tipo, 'improcedente')
  // Recurso provido: a sentença anterior não vale mais como desfecho. Não provido: vale, e fica marcado.
  assert.equal(seq([['2026-06-01', 'ACORDAM em DAR PROVIMENTO ao recurso do réu.'], ['2026-01-10', 'JULGO PROCEDENTE o pedido.']]).tipo, 'recurso_provido')
  const mantida = seq([['2026-06-01', 'ACORDAM em NEGAR PROVIMENTO ao recurso.'], ['2026-01-10', 'JULGO PROCEDENTE o pedido.']])
  assert.deepEqual([mantida.tipo, mantida.paraOTitular, mantida.mantidaEmRecurso, mantida.data, mantida.recursoEm], ['procedente', 'favoravel', true, '2026-01-10', '2026-06-01'])
  // Nome do último andamento: negativos e de recurso não contam.
  const and = nome => desfechoDe([], { nome, data: '2026-01-01' }, 'Autor')?.tipo ?? null
  assert.deepEqual(['Homologação de Transação', 'Audiência de conciliação realizada sem acordo', 'Não homologado o acordo', 'Homologação de Desistência de Recurso', 'Improcedência'].map(and), ['acordo', null, null, null, 'improcedente'])
  // Posição do trecho com caracteres de duas unidades antes do dispositivo, e casamento depois de 100 mil caracteres.
  const emoji = desfechoDe([{ data: null, texto: `${'😀'.repeat(70)} JULGO PROCEDENTE o pedido.` }], null, 'Autor')
  assert.ok(emoji.trecho.includes('JULGO PROCEDENTE o pedido'))
  assert.ok(desfechoDe([{ data: null, texto: `${'Relatório. '.repeat(11000)}JULGO PROCEDENTE o pedido.` }], null, 'Autor').trecho.includes('JULGO PROCEDENTE'))
  // Texto adverso não trava a leitura.
  const inicio = Date.now()
  for (const t of ['HOMOLOGO'.repeat(25000), 'HOMOLOGO '.repeat(22000), 'JULGO, '.repeat(28000), 'EXTINGO a '.repeat(20000), '"'.repeat(200000)]) desfechoDe([{ data: null, texto: t }], null, 'Autor')
  assert.ok(Date.now() - inicio < 3000, `levou ${Date.now() - inicio} ms`)
  // Desfecho guardado malformado não derruba o resumo.
  for (const d of [{ tipo: 'procedente' }, { tipo: 'procedente', rotulo: 7, data: {}, trecho: [] }, 'x', { tipo: 'constructor' }]) {
    const r = resumirProcessoEmTexto({ numeroCnj: '1', polo: 'Autor' }, { desfechoLido: d }, [])
    assert.ok(typeof r.texto === 'string')
  }
  assert.equal(resumirProcessoEmTexto({ numeroCnj: '1', polo: 'Autor' }, { desfechoLido: { tipo: 'procedente', rotulo: 7 } }, []).desfecho.rotulo, 'Pedido procedente')
})

test('limite de tempo: módulo pago não aceita menos de 20 s (o serviço desistiria antes da resposta, já cobrada)', () => {
  const { carregarConfig } = require('../src/config')
  const base = { MODO: 'producao', CHAVE_CIFRA: Buffer.alloc(32, 1).toString('base64'), CHAVE_HMAC: Buffer.alloc(32, 2).toString('base64'), CHAVES_API_SHA256: 'a'.repeat(64), BANCO: ':memory:', FONTE_CADASTRO: 'infosimples-receita-cpf', INFOSIMPLES_TOKEN: 'tk' }
  assert.throws(() => carregarConfig({ ...base, TEMPO_LIMITE_MS_CADASTRO: '15000' }), /TEMPO_LIMITE_MS_CADASTRO/)
  assert.equal(carregarConfig({ ...base, TEMPO_LIMITE_MS: '15000' }).tempoLimitePorFonte.cadastro, 90000)
  assert.equal(carregarConfig({ ...base, TEMPO_LIMITE_MS_CADASTRO: '20000' }).tempoLimitePorFonte.cadastro, 20000)
})

test('trecho do desfecho: vai até o fim da frase e sem e-mail, telefone, RG ou número de 11 dígitos', () => {
  const { desfechoDe } = require('../src/resumo-processo')
  const d = desfechoDe([{ data: null, texto: 'Vistos. JULGO PROCEDENTE o pedido, na forma do art. 487, I, do CPC, para condenar JOAO TERCEIRO, RG 12.345.678-9, CPF 11144477735, joao@exemplo.com, (21) 99999-8888, ao pagamento de R$ 5.000,00. Intime-se o réu na Rua das Flores, 10.' }], null, 'Autor')
  assert.ok(d.trecho.includes('JULGO PROCEDENTE') && d.trecho.includes('art. 487, I, do CPC'))
  for (const x of ['12.345.678-9', '11144477735', 'joao@exemplo.com', '99999-8888', 'Rua das Flores']) assert.ok(!d.trecho.includes(x), x)
  assert.ok(d.trecho.includes('R$ 5.000,00'))
})

test('desfecho estimado (rodada 6): vários réus, relatório × dispositivo, aspas, classes novas, ementa e trecho', () => {
  const { desfechoDe } = require('../src/resumo-processo')
  const um = (texto, polo) => { const d = desfechoDe([{ data: '2026-01-10', texto }], null, polo); return d ? `${d.tipo}/${d.paraOTitular}` : null }
  const casos = [
    ['Autor', 'JULGO PROCEDENTE EM PARTE o pedido, para condenar o réu a pagar R$ 1.234,56, e IMPROCEDENTE o pedido de danos morais.', 'misto/indefinido'],
    ['Réu', 'JULGO PROCEDENTES OS PEDIDOS para: a) declarar a inexistência do débito; b) condenar a ré a pagar R$ 3.000,00.', 'procedente/desfavoravel'],
    ['Réu', 'JULGO EXTINTA a presente execução fiscal, com fulcro no art. 924, inciso II, do CPC.', 'execucao_extinta/indefinido'],
    ['Réu', 'Reconheço a prescrição intercorrente e, por consequência, JULGO EXTINTO o processo, com resolução do mérito, art. 487, II, do CPC c/c art. 40, § 4º, da LEF.', 'prescricao/favoravel'],
    ['Réu', 'pronuncio a prescrição da pretensão autoral e julgo extinto o feito com resolução de mérito.', 'prescricao/favoravel'],
    ['Autor', 'decide a 5ª Vara do Trabalho julgar PARCIALMENTE PROCEDENTE a reclamação ajuizada em face de EMPRESA UM LTDA.', 'procedente_em_parte/parcial'],
    ['Autor', 'resolve o Juízo ACOLHER EM PARTE os pedidos.', 'procedente_em_parte/parcial'],
    ['Autor', 'julgo IMPROCEDENTE a reclamação trabalhista.', 'improcedente/desfavoravel'],
    ['Autor', 'decido REJEITAR os pedidos formulados na inicial.', 'improcedente/desfavoravel'],
    ['Autor', 'JULGO PROCEDENTE o pedido para DECRETAR O DIVÓRCIO do casal.', 'procedente/favoravel'],
    ['Réu', 'HOMOLOGO, para que produza seus jurídicos efeitos, o acordo de alimentos, art. 487, III, b.', 'acordo/indefinido'],
    ['Réu', 'HOMOLOGO o reconhecimento da procedência do pedido, na forma do art. 487, III, a.', 'reconhecimento_do_pedido/desfavoravel'],
    ['Autor', 'HOMOLOGO a renúncia ao direito sobre o qual se funda a ação.', 'renuncia/desfavoravel'],
    ['Réu', 'ACORDAM os Desembargadores, por unanimidade, em negar provimento ao recurso.', 'recurso_desprovido/indefinido'],
    ['Réu', 'EMENTA. APELAÇÃO. SENTENÇA REFORMADA. RECURSO CONHECIDO E PROVIDO.', 'recurso_provido/indefinido'],
    ['Réu', 'Decisão monocrática. Não conheço do recurso, por intempestivo.', 'recurso_desprovido/indefinido'],
    ['Réu', 'ACÓRDÃO. Sentença mantida. RECURSO CONHECIDO E DESPROVIDO.', 'recurso_desprovido/indefinido'],
    // A mesma forma de ementa, citada num despacho, não é decisão deste processo.
    ['Réu', 'Nesse sentido a jurisprudência: recurso conhecido e provido. Intime-se.', null],
    ['Autor', 'com fundamento no art. 932, IV, do CPC, NEGO PROVIMENTO ao agravo de instrumento.', 'recurso_desprovido/indefinido'],
    ['Autor', 'DOU PARCIAL PROVIMENTO ao recurso para reduzir a indenização para R$ 2.000,00.', 'recurso_provido/indefinido'],
    ['Autor', 'ACORDAM em conhecer do recurso e dar-lhe parcial provimento para julgar parcialmente procedentes os pedidos.', 'procedente_em_parte/parcial'],
    ['Réu', 'ACOLHO os embargos de declaração, com efeitos infringentes, para JULGAR IMPROCEDENTE o pedido inicial.', 'improcedente/favoravel'],
    ['Réu', 'JULGO PROCEDENTE o pedido em relação ao réu BANCO UM S.A. e IMPROCEDENTE em relação à ré MARINA EXEMPLO.', 'misto/indefinido'],
    ['Réu', 'JULGO IMPROCEDENTE o pedido formulado em face de EMPRESA DOIS LTDA. e PROCEDENTE o pedido em face de MARINA EXEMPLO.', 'misto/indefinido'],
    ['Réu', 'JULGO EXTINTO o processo, sem resolução do mérito, em relação ao réu X (art. 485, VI) e determino o prosseguimento quanto aos demais.', null],
    ['Autor', 'ante o exposto, julgo procedente o pedido inicial para condenar o réu ao pagamento de r$ 8.000,00.', 'procedente/favoravel'],
    ['Autor', "a decisão agravada assim concluiu: 'JULGO PROCEDENTE o pedido'. Mantenho a decisão agravada por seus fundamentos.", null],
    ['Autor', 'O autor sustenta que o contrato "de adesão é nulo. É o relatório. JULGO PROCEDENTE o pedido para declarar "nulo" o contrato.', 'procedente/favoravel'],
    ['Réu', 'ATO ORDINATÓRIO. De ordem, fica a parte autora intimada a se manifestar.', null],
    ['Réu', 'Cumpra-se o v. acórdão. Dê-se ciência às partes e arquivem-se.', null],
    // O relatório do acórdão repete a sentença recorrida: vale o dispositivo, que vem depois.
    ['Autor', 'Trata-se de apelação contra sentença que houve por bem julgar procedentes em parte os pedidos. Voto. DOU PROVIMENTO ao recurso do réu para julgar improcedentes os pedidos.', 'improcedente/desfavoravel'],
    ['Autor', 'O juízo houve por bem julgar improcedente o pedido. ACORDAM em dar provimento ao recurso para julgar procedente o pedido.', 'procedente/favoravel'],
    ['Réu', 'JULGO PROCEDENTES OS PRESENTES EMBARGOS DE TERCEIRO.', null],
    ['Réu', 'JULGO EXTINTO O PROCESSO DE EXECUÇÃO pelo pagamento.', 'execucao_extinta/indefinido'],
    ['Autor', 'JULGO EXTINTO O PROCESSO, sem apreciação do mérito, art. 51, I, da Lei 9.099/95.', 'extinto_sem_merito/indefinido'],
    ['Autor', 'DECLARO EXTINTO o feito, sem análise do mérito.', 'extinto_sem_merito/indefinido'],
    ['Autor', 'HOMOLOGO A DESISTÊNCIA em relação ao réu X e determino o prosseguimento do feito quanto aos demais.', null],
    ['Autor', 'JULGO LIMINARMENTE IMPROCEDENTE o pedido, art. 332, § 1º, do CPC.', 'improcedente/desfavoravel'],
    ['Réu', 'HOMOLOGO os honorários periciais propostos e designo audiência de conciliação.', null],
    ['Réu', 'Homologo a desistência da penhora do veículo e determino o levantamento da restrição no RENAJUD.', null],
    ['Réu', 'HOMOLOGO por sentença o acordo celebrado entre as partes, bem como a renúncia ao prazo recursal.', 'acordo/indefinido'],
    ['Réu', 'HOMOLOGO a transação, conforme cálculos de fls. 30.', 'acordo/indefinido'],
  ]
  for (const [polo, texto, esperado] of casos) assert.equal(um(texto, polo), esperado, texto)
  // Trecho: para no fim da frase mesmo terminada em número, não corta em "S.A." e não deixa telefone ou CPF em formato incomum.
  const t1 = desfechoDe([{ data: null, texto: 'JULGO IMPROCEDENTE o pedido, art. 487, I, do CPC/2015. Intime-se JOAO TERCEIRO, CPF nº 111.444.777/35, (021) 99999-8888.' }], null, 'Autor').trecho
  assert.ok(t1.includes('CPC/2015') && !t1.includes('JOAO') && !t1.includes('99999'))
  const t2 = desfechoDe([{ data: null, texto: 'JULGO PROCEDENTE o pedido formulado em face de BANCO UM S.A. para condenar o réu ao pagamento de R$ 5.000,00. Custas pelo réu.' }], null, 'Autor').trecho
  assert.ok(t2.includes('para condenar o réu') && t2.includes('R$ 5.000,00') && !t2.includes('Custas'))
  const t3 = desfechoDe([{ data: null, texto: 'JULGO PROCEDENTE o pedido para condenar JOAO, identidade 12.345.678-9, CPF 111.444.777 - 35, tel (21) 9 9999-8888 e 2222-3333, no processo 5001234-12.2024.8.19.0001, Tema 660 RG, em 10/03/2026' }], null, 'Autor').trecho
  for (const x of ['12.345.678-9', '777 - 35', '9999-8888', '2222-3333']) assert.ok(!t3.includes(x), x)
  for (const x of ['5001234-12.2024.8.19.0001', 'Tema 660 RG', '10/03/2026']) assert.ok(t3.includes(x), x)
  // Custo com entradas adversas.
  const inicio = Date.now()
  for (const t of ['\u201c'.repeat(200000), '"A '.repeat(60000), "'A ".repeat(60000), 'JULGO PROCEDENTE '.repeat(12000), 'HOMOLOGO a '.repeat(18000), 'a@'.repeat(100000)]) desfechoDe([{ data: null, texto: t }], null, 'Autor')
  assert.ok(Date.now() - inicio < 4000, `levou ${Date.now() - inicio} ms`)
})

test('TCU: registro achado com listas sem resposta aparece no alerta e no relatório', () => {
  const { consolidar } = require('../src/consolidar')
  const fontes = { judicial: { situacao: 'ok', dados: { completo: true, processos: [], cobertura: [{ tribunal: 'TCU', meio: 'certidao', situacao: 'ok', certidao: { consta: true, listas: ['inidoneos'], listasNaoConsultadas: 3 } }] } } }
  const { alertas, resumo } = consolidar(fontes, 'Marina Exemplo', {})
  assert.match(alertas.find(a => a.codigo === 'sancao_tcu').mensagem, /3 lista\(s\) do TCU não responderam/)
  const { relatorioHtml } = require('../src/relatorio')
  assert.match(relatorioHtml({ id: 'x', situacao: 'concluida', fontes, resumo, alertas }), /certidão positiva \(3 lista\(s\) não responderam\)/)
})

test('desfecho: transcrição anunciada por dois-pontos com aspa que nunca fecha não é decisão', () => {
  const { desfechoDe } = require('../src/resumo-processo')
  const um = texto => desfechoDe([{ data: null, texto }], null, 'Autor')?.tipo ?? null
  assert.equal(um('Trata-se de embargos contra a sentença embargada: "JULGO IMPROCEDENTE o pedido. Intimem-se as partes para manifestação'), null)
  assert.equal(um('O autor sustenta que o contrato "de adesão é nulo. É o relatório. JULGO PROCEDENTE o pedido.'), 'procedente')
})

test('cifra: dois blocos do mesmo conteúdo começam diferente (a marca do cache de confirmados depende disso)', () => {
  const { cifrarJson } = require('../src/cripto')
  const chave = Buffer.alloc(32, 7)
  const [a, b] = [cifrarJson(chave, { x: 1 }, 'analise:1'), cifrarJson(chave, { x: 1 }, 'analise:1')]
  assert.notEqual(Buffer.from(a.subarray(0, 48)).toString('hex'), Buffer.from(b.subarray(0, 48)).toString('hex'))
})

test('desfecho estimado (rodada 7): dois "JULGO", capítulo acessório, negações nos tipos novos, citações que são a decisão', () => {
  const { desfechoDe } = require('../src/resumo-processo')
  const um = (texto, polo) => { const d = desfechoDe([{ data: '2026-01-10', texto }], null, polo); return d ? `${d.tipo}/${d.paraOTitular}` : null }
  const casos = [
    ['Autor', 'JULGO PROCEDENTE o pedido de danos materiais e JULGO IMPROCEDENTE o pedido de danos morais.', 'misto/indefinido'],
    ['Réu', 'JULGO IMPROCEDENTE o pedido de danos morais e JULGO PROCEDENTE o pedido de restituição dos valores.', 'misto/indefinido'],
    ['Réu', 'JULGO PARCIALMENTE PROCEDENTE o pedido em face do primeiro réu e JULGO IMPROCEDENTE o pedido em face de MARINA EXEMPLO.', 'misto/indefinido'],
    ['Autor', 'Ante o exposto, JULGO IMPROCEDENTE o pedido inicial, art. 487, I, do CPC. Julgo procedente o pedido de justiça gratuita.', 'improcedente/desfavoravel'],
    ['Réu', 'JULGO PROCEDENTE o pedido para condenar a ré em R$ 5.000,00. Julgo improcedente a impugnação ao valor da causa.', 'procedente/desfavoravel'],
    ['Réu', 'JULGO PROCEDENTE o pedido e julgo improcedente a impugnação à gratuidade.', 'procedente/desfavoravel'],
    ['Autor', 'Na ação de cobrança, JULGO PROCEDENTE o pedido. Na ação declaratória conexa, JULGO IMPROCEDENTE o pedido.', 'misto/indefinido'],
    ['Autor', 'JULGO PROCEDENTE o pedido para condenar o réu em R$ 8.000,00. JULGO IMPROCEDENTE o pedido de condenação do autor por litigância de má-fé.', 'procedente/favoravel'],
    ['Autor', 'ACORDAM, por maioria, em negar provimento ao recurso, vencido o relator, que dava provimento para julgar procedente o pedido.', 'recurso_desprovido/indefinido'],
    ['Autor', 'Reconheço a prescrição das parcelas anteriores a 2019 e julgo procedente em parte o pedido.', 'procedente_em_parte/parcial'],
    ['Autor', 'Afasto a prescrição arguida pelo réu e declaro saneado o feito.', null],
    ['Autor', 'Declaro a decadência do direito de reclamar pelos vícios e julgo extinto o processo, art. 487, II.', 'prescricao/desfavoravel'],
    ['Autor', 'Declaro a prescrição da pretensão relativa às parcelas vencidas antes de 10/03/2019. Especifiquem as partes as provas.', null],
    ['Autor', 'Declaro a prescrição da pretensão executiva e JULGO PROCEDENTES os embargos à execução.', null],
    ['Réu', 'Reconheço a prescrição da pretensão deduzida na reconvenção. Prossiga-se quanto ao pedido principal.', null],
    ['Réu', 'NÃO HOMOLOGO o reconhecimento do pedido, por versar direito indisponível.', null],
    ['Autor', 'HOMOLOGO a renúncia ao direito de recorrer manifestada pelas partes.', null],
    ['Autor', 'NÃO HOMOLOGO a renúncia ao direito sobre o qual se funda a ação, porque o advogado não tem poderes especiais.', null],
    ['Autor', 'Homologo o reconhecimento do pedido de exclusão do nome dos cadastros e JULGO IMPROCEDENTE o pedido de danos morais.', 'improcedente/desfavoravel'],
    ['Autor', 'JULGO PROCEDENTE o pedido inicial e rejeito os pedidos formulados na reconvenção.', 'procedente/favoravel'],
    ['Autor', 'Rejeito os pedidos do réu de expedição de ofício ao INSS e de suspensão do feito.', null],
    ['Autor', 'Acolho em parte os pedidos do exequente para determinar a penhora de 10% do salário.', null],
    ['Autor', 'resolve o Juízo REJEITAR os pedidos formulados na inicial.', 'improcedente/desfavoravel'],
    ['Réu', 'Diga o autor sobre o precedente (Relator Des. Fulano): APELAÇÃO. RECURSO CONHECIDO E PROVIDO. Intime-se.', null],
    ['Réu', 'Nego seguimento ao recurso especial, art. 1.030, I, do CPC.', 'recurso_desprovido/indefinido'],
    ['Autor', 'JULGO PROCEDENTE o pedido para condenar o réu a: "a) pagar R$ 1.000,00; b) retirar o nome do cadastro".', 'procedente/favoravel'],
    ['Autor', 'Ficam as partes intimadas da sentença, cujo dispositivo segue: "JULGO IMPROCEDENTE o pedido, art. 487, I, do CPC."', 'improcedente/desfavoravel'],
    ['Autor', 'O réu alegou: "não devo nada. É o relatório. Decido. JULGO PROCEDENTE o pedido para condenar o réu.', 'procedente/favoravel'],
    ['Autor', 'A cláusula \u201cquinta" é abusiva. JULGO PROCEDENTE o pedido para declarar \u201cnula\u201d a cláusula.', 'procedente/favoravel'],
    ['Réu', 'JULGO EXTINTO o processo, sem resolução do mérito, art. 485, VI, do CPC, em relação ao réu BANCO UM S.A., prosseguindo-se quanto aos demais.', null],
    ['Autor', 'JULGO PROCEDENTE o pedido em face de BANCO UM S.A. JULGO IMPROCEDENTE o pedido contraposto.', 'procedente/favoravel'],
    ['Réu', 'JULGO IMPROCEDENTE o pedido em face de EMPRESA UM, com sede na Av. Brasil, 100, e PROCEDENTE o pedido em face de MARINA EXEMPLO.', 'misto/indefinido'],
    ['Autor', 'HOMOLOGO o acordo parcial quanto aos alimentos e determino o prosseguimento quanto à partilha.', null],
  ]
  for (const [polo, texto, esperado] of casos) assert.equal(um(texto, polo), esperado, texto)
  // Citação de recurso num despacho posterior não mexe na sentença; agravo de instrumento não conhecido não a "mantém".
  const seq = pubs => desfechoDe(pubs.map(([data, texto]) => ({ data, texto })), null, 'Autor')
  const s3 = seq([['2026-03-01', 'Vista ao réu sobre o voto do relator em caso análogo: RECURSO PROVIDO. Intime-se.'], ['2026-01-10', 'JULGO PROCEDENTE o pedido.']])
  assert.deepEqual([s3.tipo, s3.mantidaEmRecurso], ['procedente', undefined])
  const s5 = seq([['2026-03-01', 'Não conheço do agravo de instrumento interposto contra a decisão que indeferiu a penhora.'], ['2026-01-10', 'JULGO PROCEDENTE o pedido.']])
  assert.deepEqual([s5.tipo, s5.mantidaEmRecurso], ['procedente', undefined])
  // Trecho: intervalo de anos fica; frase terminada em "fls." encerra antes do comando seguinte; número de 11 dígitos no fim da frase sai.
  const t1 = seq([[null, 'JULGO PROCEDENTE o pedido para condenar o réu a restituir as parcelas de 2019-2020.']]).trecho
  assert.ok(t1.includes('parcelas de 2019-2020'))
  const t2 = seq([[null, 'JULGO PROCEDENTE o pedido, conforme planilha de fls. Intime-se JOAO TERCEIRO, residente na Rua A, 10, telefone 21999998888.']]).trecho
  assert.ok(!t2.includes('JOAO') && !t2.includes('21999998888'), t2)
  const t3 = seq([[null, 'JULGO PROCEDENTE o pedido para condenar JOAO TERCEIRO, celular 21999998888.']]).trecho
  assert.ok(!t3.includes('21999998888'), t3)
  const inicio = Date.now()
  for (const t of ['\u201c'.repeat(200000), 'vencido '.repeat(25000) + 'JULGO PROCEDENTE', 'JULGO PROCEDENTE S.A. '.repeat(9000), 'DECIDO '.repeat(28000), 'REJEITO os pedidos '.repeat(10000)]) seq([[null, t]])
  assert.ok(Date.now() - inicio < 5000, `levou ${Date.now() - inicio} ms`)
})
