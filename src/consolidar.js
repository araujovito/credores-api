'use strict'
const { normalizarNome, chaveNome } = require('./cpf')

// Classes em que ser réu indica cobrança de dívida contra o titular.
const COBRANCA = /EXECU|COBRAN|MONITORIA|BUSCA E APREENS|DESPEJO|CUMPRIMENTO DE SENTEN|FALENCIA|INSOLVENCIA/

const POLOS = { AUTOR: 'autor', ATIVO: 'autor', REQUERENTE: 'autor', EXEQUENTE: 'autor', REU: 'reu', PASSIVO: 'reu', REQUERIDO: 'reu', EXECUTADO: 'reu' }
const poloDe = p => normalizarNome(p).split(' ').map(palavra => POLOS[palavra]).find(Boolean) || 'outros'

// Gera o resumo e os alertas de revisão humana a partir das fontes já
// validadas. Nada aqui decide sobre a pessoa: só organiza e aponta o que
// precisa ser conferido.
// identidades (opcional): { numeroCnj: { conclusao, sinais } }, de src/identidade.js.
function consolidar(fontes, nomeAutorizado, identidades = {}) {
  const alertas = []
  const alerta = (fonte, codigo, mensagem) => alertas.push({ fonte, codigo, mensagem })
  const resumo = {}

  for (const [fonte, r] of Object.entries(fontes)) {
    if (r.situacao === 'falha') alerta(fonte, 'consulta_falhou', `Consulta não concluída (${r.erro}). Resultado pendente de verificação.`)
    if (r.situacao === 'sem_integracao') alerta(fonte, 'sem_integracao', 'Fonte sem integração aprovada. Nenhum dado foi consultado.')
  }

  const cadastro = fontes.cadastro?.situacao === 'ok' ? fontes.cadastro.dados : null
  if (cadastro) {
    if (normalizarNome(cadastro.nome) !== normalizarNome(nomeAutorizado)) {
      alerta('cadastro', 'nome_divergente', 'O nome retornado difere do nome no termo de autorização. Conferir identidade.')
    }
    if (normalizarNome(cadastro.situacao) !== 'REGULAR') alerta('cadastro', 'situacao_cpf', `Situação do CPF: ${cadastro.situacao}.`)
    if (cadastro.parcial) alerta('cadastro', 'cadastro_parcial', 'A fonte devolveu o cadastro incompleto.')
  }
  const nomeReferencia = normalizarNome(cadastro?.nome || nomeAutorizado)

  if (fontes.financeiro?.situacao === 'ok') {
    const vistos = new Map()
    let duplicados = 0, semIdentificador = 0
    for (const r of fontes.financeiro.dados.registros) {
      if (!r.id) semIdentificador++
      const chave = r.id || `${normalizarNome(r.credor)}|${r.data}|${r.valorCentavos}`
      if (vistos.has(chave)) { duplicados++; continue }
      vistos.set(chave, r)
    }
    const unicos = [...vistos.values()]
    const comValor = unicos.filter(r => r.valorCentavos !== null)
    resumo.financeiro = {
      totalCentavos: comValor.reduce((s, r) => s + r.valorCentavos, 0),
      registrosUnicos: unicos.length,
      duplicadosRemovidos: duplicados,
      semValor: unicos.length - comValor.length,
      totalParcial: comValor.length < unicos.length,
    }
    if (duplicados) alerta('financeiro', 'duplicados', `${duplicados} registro(s) repetido(s) não entraram no total.`)
    if (resumo.financeiro.totalParcial) alerta('financeiro', 'total_parcial', `${resumo.financeiro.semValor} registro(s) sem valor informado: o total é parcial.`)
    if (semIdentificador) alerta('financeiro', 'sem_identificador', `${semIdentificador} registro(s) sem identificador: duplicidade checada por credor, data e valor.`)
  }

  if (fontes.judicial?.situacao === 'ok') {
    const vistos = new Set()
    const grupos = { autor: [], reu: [], outros: [] }
    let possiveisHomonimos = 0, homonimosProvaveis = 0, naoDeclarados = 0, soDeclarados = 0, porNome = 0
    for (const p of fontes.judicial.dados.processos) {
      const chave = `${String(p.numeroCnj).replace(/\D/g, '')}|${normalizarNome(p.polo)}`
      if (vistos.has(chave)) continue
      vistos.add(chave)
      const identidade = Object.hasOwn(identidades, p.numeroCnj) ? identidades[p.numeroCnj] : undefined
      // CPF do titular no texto do processo, ou conferência de uma pessoa, encerram a dúvida.
      const resolvida = identidade?.sinais.some(s => ['cpf_no_texto', 'conferido_na_revisao', 'declarado_pelo_titular'].includes(s)) ||
        (p.identificadoPor === 'nome' && identidade?.sinais.includes('identificado_por_cpf')) // o mesmo número também veio pelo CPF
      const revisarIdentidade = !resolvida && ((Boolean(p.parteNome) && ![nomeReferencia, nomeAutorizado].map(chaveNome).includes(chaveNome(p.parteNome))) ||
        (p.identificadoPor !== undefined && p.identificadoPor !== 'cpf'))
      if (revisarIdentidade) possiveisHomonimos++
      if (revisarIdentidade && identidade?.conclusao === 'homonimo_provavel') homonimosProvaveis++
      if (identidade?.naoDeclarado) naoDeclarados++
      if (p.identificadoPor === 'declaracao') soDeclarados++
      if (p.identificadoPor === 'nome') porNome++
      grupos[poloDe(p.polo)].push({ ...p, revisarIdentidade, ...(identidade ? { identidade: identidade.conclusao } : {}), ...(identidade?.naoDeclarado ? { naoDeclarado: true } : {}) })
    }
    const cobertura = fontes.judicial.dados.cobertura
    resumo.judicial = { completo: fontes.judicial.dados.completo, quantidade: vistos.size, ...grupos, ...(cobertura ? { cobertura } : {}) }
    for (const c of cobertura || []) {
      const como = { cpf: 'pelo CPF', nome: 'pelo nome', certidao: 'da certidão' }[c.meio]
      if (c.situacao === 'falha' && ['CNIA', 'TCU'].includes(c.tribunal)) alerta('judicial', 'cadastro_nao_consultado', `A consulta ao cadastro ${c.tribunal === 'CNIA' ? 'de improbidade do CNJ' : 'de sanções do TCU'} falhou (${c.erro}): repetir a análise para ter esse resultado.`)
      else if (c.situacao === 'falha') alerta('judicial', 'tribunal_nao_consultado', c.tribunal === 'BRASIL' ? `A busca pelo nome no diário nacional falhou (${c.erro}): processos achados só pelo nome podem estar faltando.` : `A consulta ${como} no ${c.tribunal} falhou (${c.erro}): processos desse tribunal podem estar faltando.`)
      if (c.tribunal === 'CNIA') {
        if (c.certidao?.consta) alerta('judicial', 'improbidade', `Consta registro no cadastro de condenações por improbidade e inelegibilidade do CNJ${c.quantidade ? ` (${c.quantidade})` : ''}: ler a certidão.`)
      } else if (c.tribunal === 'TCU') {
        const NOMES = { inabilitados: 'inabilitados para função pública', inidoneos: 'licitantes inidôneos', contasIrregulares: 'contas julgadas irregulares', finsEleitorais: 'contas irregulares com implicação eleitoral' }
        if (c.certidao?.consta) alerta('judicial', 'sancao_tcu', `Consta registro no TCU (${(c.certidao.listas ?? []).map(l => (Object.hasOwn(NOMES, l) ? NOMES[l] : l)).join('; ') || 'lista não informada'}): conferir o acórdão no site do TCU.${c.certidao.listasNaoConsultadas ? ` ${c.certidao.listasNaoConsultadas} lista(s) do TCU não responderam: repetir a consulta.` : ''}`)
      } else if (c.certidao?.consta) {
        const listaPeloNome = (cobertura || []).some(o => [c.tribunal, 'BRASIL'].includes(o.tribunal) && o.meio === 'nome' && o.situacao === 'ok')
        alerta('judicial', 'acao_trabalhista', `A certidão do ${c.tribunal} é positiva: consta ação trabalhista. ${listaPeloNome ? 'A lista abaixo veio da busca pelo nome e pode não estar completa' : 'A lista não é obtida pelo CPF'}; ler a certidão e conferir com o titular.`)
      }
    }
    if (!fontes.judicial.dados.completo) alerta('judicial', 'cobertura_parcial', 'Nem todas as consultas ou páginas de resultados foram obtidas: a lista pode estar incompleta.')
    if (possiveisHomonimos) alerta('judicial', 'possivel_homonimo', `${possiveisHomonimos} processo(s) com identidade a conferir (achado só pelo nome ou com nome de parte diferente): possível homônimo.`)
    if (naoDeclarados) alerta('judicial', 'processo_nao_declarado', `${naoDeclarados} processo(s) encontrado(s) não constam da lista declarada pelo titular: omissão ou homônimo, conferir.`)
    if (soDeclarados) alerta('judicial', 'declarado_nao_encontrado', `${soDeclarados} processo(s) declarado(s) pelo titular não apareceram em nenhuma busca: entraram pela declaração, e a cobertura das buscas é incompleta para este titular.`)
    // Nome com até duas palavras (fora de/da/dos) é compartilhado por muita gente.
    // Vale o nome mais longo entre os usados na busca (o do termo e o da Receita).
    if (porNome && Math.max(...[nomeAutorizado, nomeReferencia].map(n => chaveNome(n).split(' ').filter(Boolean).length)) <= 2) alerta('judicial', 'nome_curto', 'O nome do titular tem até duas palavras: na busca pelo nome, a chance de homônimo é alta.')
    if (homonimosProvaveis) alerta('judicial', 'homonimo_provavel', `${homonimosProvaveis} processo(s) trazem, junto do nome, o CPF de outra pessoa: indício de homônimo. Ler a publicação antes de decidir.`)
    const cobrancas = grupos.reu.filter(p => COBRANCA.test(normalizarNome(p.classe)))
    if (cobrancas.length) alerta('judicial', 'reu_em_cobranca', `${cobrancas.length} processo(s) em que o titular é réu em cobrança, execução ou despejo: conferir valor e situação.`)
    if (grupos.autor.length && !grupos.reu.length && !grupos.outros.length) alerta('judicial', 'somente_autor', 'Em todos os processos encontrados o titular é autor (foi quem entrou com a ação).')
    if (vistos.size) alerta('judicial', 'processo_nao_e_condenacao', 'Participação em processo não comprova condenação nem dívida.')
  }

  if (cadastro?.anoObito) alerta('cadastro', 'titular_falecido', `A Receita registra óbito em ${cadastro.anoObito}.`)

  if (fontes.dividas?.situacao === 'ok') {
    const { pgfn, trabalhista, estadualRj } = fontes.dividas.dados
    resumo.dividas = { pgfn, trabalhista, ...(estadualRj ? { estadualRj } : {}) }
    for (const [parte, nomeParte] of [[pgfn, 'PGFN'], [trabalhista, 'CNDT'], ...(estadualRj ? [[estadualRj, 'A dívida ativa do Estado do RJ']] : [])]) {
      if (parte.situacao === 'falha') alerta('dividas', 'consulta_parcial', `${nomeParte} não respondeu (${parte.erro}): resultado de dívidas incompleto.`)
    }
    if (pgfn.consta) alerta('dividas', 'divida_ativa_uniao', pgfn.totalCentavos === null
      ? 'Inscrito em dívida ativa da União/FGTS; valor não pôde ser lido, conferir na fonte.'
      : `Inscrito em dívida ativa da União/FGTS: total de R$ ${(pgfn.totalCentavos / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}.`)
    if (estadualRj?.consta) alerta('dividas', 'divida_ativa_estadual', `A consulta à dívida ativa do Estado do RJ devolveu ${estadualRj.registros} registro(s)${Number.isSafeInteger(estadualRj.totalCentavos) ? `: R$ ${(estadualRj.totalCentavos / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}` : ''}. Conferir no comprovante.`)
    if (trabalhista.consta) alerta('dividas', 'debito_trabalhista', `Consta no Banco Nacional de Devedores Trabalhistas (${trabalhista.totalProcessos} processo(s)).`)
  }

  if (fontes.criminal?.situacao === 'ok' && fontes.criminal.dados.resultado === 'nao_emitida') {
    alerta('criminal', 'certidao_nao_emitida', 'A certidão não foi emitida online. Isso não indica registro criminal: a fonte pede atendimento presencial (ex.: homônimos).')
  }
  if (fontes.criminal?.situacao === 'ok' && fontes.criminal.documentos?.length === 0) {
    alerta('criminal', 'comprovante_ausente', 'O comprovante da certidão não pôde ser obtido: conferir pelo código de validação.')
  }
  if (fontes.criminal?.situacao === 'ok' && fontes.criminal.dados.resultado === 'consta') {
    alerta('criminal', 'certidao_positiva', 'Certidão com registro: ler o documento integral antes de qualquer conclusão.')
  }

  return { resumo, alertas }
}

module.exports = { consolidar }
