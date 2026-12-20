'use strict'
// Resumo de um processo em linguagem corrente, montado só com o que a análise
// já guarda: classe, assunto e andamentos (DataJud), partes e texto das
// decisões publicadas (DJEN). Nada é buscado aqui e nenhum arquivo dos autos
// é baixado.
//
// O "desfecho" é uma ESTIMATIVA por expressões que sentenças e decisões
// costumam usar ("JULGO PROCEDENTE", "HOMOLOGO o acordo"). Não substitui a
// leitura da decisão: o trecho que serviu de base vai junto, com a data.

const { chaveNome } = require('./cpf')

// Mesmo comprimento do original (uma unidade por unidade, inclusive em emoji e
// outros caracteres de duas unidades), sem acento e em maiúsculas: a posição
// achada aqui vale no texto original.
const plano = t => String(t ?? '').replace(/[\s\S]/g, c => { const x = (c.normalize('NFD')[0] || c).toUpperCase(); return x.length === 1 ? x : c })
// Citações (ementa, sentença transcrita) não são a decisão: viram espaços, no mesmo comprimento. Aspas duplas,
// simples e tipográficas; a aspa tem de abrir colada à palavra seguinte e fechar colada à anterior, para que
// uma aspa perdida não engula o dispositivo.
const RE_CITACAO = /(?<![A-Z0-9])"(?=\S)[^"]{0,1500}?(?<=\S)"(?![A-Z0-9])|\u201c[^\u201d]{0,1500}\u201d|(?<![A-Z0-9])'(?=\S)[^']{0,1500}?(?<=\S)'(?![A-Z0-9])|\u2018[^\u2019]{0,1500}\u2019/g
// Transcrição anunciada por dois-pontos cuja aspa nunca fecha ("…assim dispôs: \"JULGO…"): o resto do texto
// (até 1.500 caracteres) também é citação. Aspa solta no meio de uma frase não entra aqui.
const RE_CITACAO_ABERTA = /:\s*["\u201c](?=\S)[^"\u201c\u201d]{0,1500}$/
const semCitacoes = t => t.replace(RE_CITACAO, m => ' '.repeat(m.length)).replace(RE_CITACAO_ABERTA, m => ' '.repeat(m.length))

// Pedaços das expressões. X: qualquer coisa dentro da mesma frase; o ponto de número, de "art." e de
// abreviação ("S.A.", "LTDA.", "fls.") não a encerra.
const X = '(?:[^.;]|(?<=\\d)\\.(?=\\d)|(?<=\\b(?:ARTS?|LTDA|CIA|FLS?|INC|N|S|S\\.A|DRA?|SRA?))\\.)'
// "JULGO", "julgar" (dispositivo trabalhista e de acórdão), com fundamento intercalado entre vírgulas.
const J = `\\b(?:JULGO|JULGAR|JULGA-SE)\\b(?:,${X}{0,120}?,)?\\s+`
const ADV = '(?:(?:TOTALMENTE|INTEIRAMENTE|INTEGRALMENTE|LIMINARMENTE)\\s+)?'
// O verbo é exigido: "sob pena de extinção, art. 485" num despacho não extingue nada.
const EXT = '\\b(?:(?:JULGO|DECLARO)\\s+EXTINT[AO]|EXTINGO)\\b'
// Extinção ou desistência só quanto a uma das partes: o processo continua.
const SO_EM_PARTE = '\\b(?:EM\\s+RELACAO\\s+A(?:O|OS|S)?|QUANTO\\s+A(?:O|OS|S)?|SOMENTE\\s+EM|APENAS\\s+EM|PROSSIGA|PROSSEGUIMENTO)\\b'
// "JULGO PROCEDENTES os embargos / a impugnação / a reconvenção": o objeto é um incidente, não o pedido da ação.
const NAO_INCIDENTE = '(?!\\s+(?:OS?|AS?)\\s+(?:PRESENTES?\\s+)?(?:EMBARGOS|IMPUGNACAO|RECONVENCAO|PEDIDO\\s+CONTRAPOSTO|PEDIDO\\s+RECONVENCIONAL|EXCECAO|INCIDENTE|DENUNCIACAO|OPOSICAO))'
// Forma de ementa ("RECURSO CONHECIDO E PROVIDO") só vale em texto de acórdão ou decisão de relator: num
// despacho ela costuma ser jurisprudência citada.
const DE_TRIBUNAL = /\b(?:ACORDAM|ACORDAO|VOTO|MONOCRATICA|EMENTA|RELATORA?)\b/
const re = fonte => new RegExp(fonte, 'g')

// Na ordem em que são testados: o mais específico primeiro. O quarto campo, quando há, é uma condição sobre o texto inteiro.
const DESFECHOS = [
  // Entre HOMOLOGO e o acordo não pode haver outro objeto (cálculos, honorários, desistência); depois dele, pode ("…bem como a renúncia ao prazo").
  ['acordo', 'Acordo homologado', re('(?<!\\bNAO\\s)(?<!\\bDEIXO\\s+DE\\s)\\bHOMOLOGO\\b(?:(?!\\b(?:CALCULOS?|LAUDO|PROJETO|CONTAS?|DESISTENCIA|RENUNCIA|HONORARIOS|PENHORA|ARREMATACAO|DESIGNO|REDESIGNO)\\b)[^.;]){0,90}?\\b(?:ACORDO|TRANSACAO|CONCILIACAO|AUTOCOMPOSICAO)\\b')],
  ['desistencia', 'Desistência homologada', re(`(?<!\\bNAO\\s)\\bHOMOLOGO\\b[^.;]{0,60}?\\bDESISTENCIA\\b(?!\\s+D[OA]S?\\s+(?:RECURSO|APELACAO|AGRAVO|EMBARGOS|PRAZO|OITIVA|TESTEMUNHAS?|PROVA|PERICIA|DEPOIMENTO|PENHORA|ARRESTO|BLOQUEIO|LEILAO|PEDIDO\\s+DE))(?![^.;]{0,80}?${SO_EM_PARTE})`)],
  ['reconhecimento_do_pedido', 'Pedido reconhecido pelo réu', re('\\bHOMOLOGO\\b[^.;]{0,40}?\\bRECONHECIMENTO\\s+(?:JURIDICO\\s+)?D[AO]\\s+(?:PROCEDENCIA\\s+D[OA]\\s+)?PEDIDO\\b')],
  ['renuncia', 'Renúncia ao direito homologada', re('\\bHOMOLOGO\\b[^.;]{0,40}?\\bRENUNCIA\\b[^.;]{0,40}?\\b(?:DIREITO|PRETENSAO)\\b')],
  // Dois pedidos ou dois réus com resultados opostos: não dá para dizer o lado.
  ['misto', 'Pedidos julgados em sentidos diferentes', re(`${J}${ADV}PROCEDENTES?\\b${X}{0,160}?\\bIMPROCEDENTES?\\b|${J}${ADV}IMPROCEDENTES?\\b${X}{0,160}?\\bPROCEDENTES?\\b`)],
  ['procedente_em_parte', 'Pedido procedente em parte', re(`${J}(?:PARCIALMENTE\\s+PROCEDENTES?|PROCEDENTES?,?\\s+EM\\s+PARTE)|\\b(?:ACOLHO|ACOLHER|ACOLHE-SE)\\s+(?:EM\\s+PARTE|PARCIALMENTE)\\s+OS?\\s+PEDIDOS?\\b(?!\\s+DE\\b)`)],
  ['improcedente', 'Pedido improcedente', re(`${J}${ADV}IMPROCEDENTES?\\b${NAO_INCIDENTE}|\\b(?:REJEITO|REJEITAR|REJEITA-SE)\\s+(?:TODOS\\s+)?OS\\s+PEDIDOS\\b(?!\\s+(?:DE\\b|CONTRAPOSTOS?|RECONVENCIONA))`)],
  ['procedente', 'Pedido procedente', re(`${J}${ADV}PROCEDENTES?\\b${NAO_INCIDENTE}`)],
  ['prescricao', 'Prescrição ou decadência reconhecida', re('(?<!\\bNAO\\s)\\b(?:PRONUNCIO|RECONHECO|DECLARO)\\s+A\\s+(?:PRESCRICAO|DECADENCIA)\\b(?!\\s+(?:PARCIAL|QUINQUENAL|DAS\\s+PARCELAS|DOS\\s+CREDITOS\\s+ANTERIORES))')],
  ['execucao_extinta', 'Execução extinta', re(`${EXT}\\s+(?:A\\s+|O\\s+)?(?:PRESENTE\\s+)?(?:PROCESSO\\s+DE\\s+)?(?:EXECUCAO|CUMPRIMENTO\\s+DE\\s+SENTENCA|FEITO\\s+EXECUTIVO)|${EXT}[^.;]{0,120}?\\bART(?:IGO)?S?\\.?\\s*92[45]\\b`)],
  ['extinto_sem_merito', 'Extinto sem julgamento do mérito', re(`${EXT}(?![^.;]{0,80}?${SO_EM_PARTE})[^.;]{0,160}?(?:SEM\\s+(?:RESOLUCAO|JULGAMENTO|EXAME|APRECIACAO|ANALISE)\\s+D[EO]\\s+MERITO|SEM\\s+RESOLVER\\s+O\\s+MERITO|\\bART(?:IGO)?S?\\.?\\s*485\\b)`)],
  // Recurso: por último. Provido muda a decisão anterior (não se desce até ela); desprovido ou não conhecido a mantém.
  ['recurso_provido', 'Recurso provido (a decisão anterior foi alterada)', re('\\b(?:DOU|DAR|DA-SE|DEU|DERAM)(?:-LHES?|-SE)?\\s+(?:PARCIAL\\s+)?PROVIMENTO\\b')],
  ['recurso_provido', 'Recurso provido (a decisão anterior foi alterada)', re('\\bRECURSOS?\\s+(?:CONHECIDOS?\\s+E\\s+)?(?:PARCIALMENTE\\s+)?PROVIDOS?\\b'), DE_TRIBUNAL],
  ['recurso_desprovido', 'Recurso não provido (a decisão anterior foi mantida)', re('\\b(?:NEGO|NEGAR|NEGA-SE|NEGOU|NEGARAM)(?:-LHES?|-SE)?\\s+(?:PROVIMENTO|SEGUIMENTO)\\b|\\bNAO\\s+CONHEC(?:O|ER)\\s+D[OA]S?\\s+(?:RECURSO|APELACAO|AGRAVO)\\b')],
  ['recurso_desprovido', 'Recurso não provido (a decisão anterior foi mantida)', re('\\bRECURSOS?\\s+(?:CONHECIDOS?\\s+E\\s+)?(?:DESPROVIDOS?|IMPROVIDOS?|NAO\\s+(?:PROVIDOS?|CONHECIDOS?))\\b'), DE_TRIBUNAL],
]
// Julgamento do pedido: o relatório de um acórdão repete a sentença recorrida ("julgou procedentes em parte…")
// antes do dispositivo. Entre estes tipos vale a ÚLTIMA ocorrência no texto, não a primeira por ordem de tipo.
const JULGAMENTO = new Set(['misto', 'procedente_em_parte', 'improcedente', 'procedente'])
const primeira = (expressao, t) => { expressao.lastIndex = 0; return expressao.exec(t) }
function ultima(expressao, t) { let m = null; for (const x of t.matchAll(expressao)) m = x; return m }
// Devolve [tipo, rotulo, casamento] do desfecho do texto (já plano e sem citações), ou null.
function acharDesfecho(t) {
  let julgado = false
  for (const [tipo, rotulo, expressao, exige] of DESFECHOS) {
    if (exige && !exige.test(t)) continue
    if (!JULGAMENTO.has(tipo)) { const m = primeira(expressao, t); if (m) return [tipo, rotulo, m]; continue }
    if (julgado) continue
    julgado = true
    let melhor = null
    for (const [tipoJ, rotuloJ, expressaoJ] of DESFECHOS.filter(d => JULGAMENTO.has(d[0]))) {
      const m = ultima(expressaoJ, t)
      // Empate de posição (o misto começa no mesmo "JULGO" do simples): fica o primeiro da ordem.
      if (m && (!melhor || m.index > melhor[2].index)) melhor = [tipoJ, rotuloJ, m]
    }
    if (melhor) return melhor
  }
  return null
}
// Nome do último andamento do DataJud, quando não há texto publicado. Nomes de
// recurso, de pedido contraposto ou negativos ("sem acordo") não contam.
const ANDAMENTO_FORA = /\b(RECURSO|CONTRAPOSTO|RECONVENCAO|NAO|SEM ACORDO|AUDIENCIA)\b/
const POR_ANDAMENTO = [
  ['acordo', /^HOMOLOGACAO D[EA] (TRANSACAO|ACORDO)/], ['desistencia', /^(HOMOLOGACAO D[EA] )?DESISTENCIA( D[OA] (ACAO|PEDIDO))?$/], ['procedente_em_parte', /PROCEDENCIA EM PARTE/],
  ['improcedente', /IMPROCEDENCIA/], ['procedente', /PROCEDENCIA/], ['execucao_extinta', /EXTINCAO DA EXECUCAO|CUMPRIMENTO DA SENTENCA/],
  ['extinto_sem_merito', /SEM RESOLUCAO D[EO] MERITO/],
]
const ROTULO = Object.fromEntries(DESFECHOS.map(([tipo, rotulo]) => [tipo, rotulo]))

// Para quem o desfecho pesa, pela posição do titular. Só nos casos em que a
// regra é direta; nos demais fica "indefinido".
function paraOTitular(tipo, polo) {
  const autor = polo === 'Autor', reu = polo === 'Réu'
  if (!autor && !reu) return 'indefinido'
  if (tipo === 'procedente' || tipo === 'reconhecimento_do_pedido') return autor ? 'favoravel' : 'desfavoravel'
  // Prescrição e renúncia ao direito encerram o pedido contra quem o fez.
  if (tipo === 'improcedente' || tipo === 'prescricao' || tipo === 'renuncia') return autor ? 'desfavoravel' : 'favoravel'
  if (tipo === 'procedente_em_parte') return 'parcial'
  return 'indefinido'
}

// Do trecho guardado saem e-mail, telefone, RG e qualquer sequência de 11 dígitos em forma de CPF (de quem
// for): ele serve para mostrar a decisão, não para identificar pessoas.
const semDadosDeContato = t => t
  .replace(/(?<![\w.+-])[\w.+-]{1,64}@[\w-]+(?:\.[\w-]+)+/g, '[e-mail omitido]')
  .replace(/(?:\(0?\d{2}\)\s?|\b0?\d{2}\s)?(?<![\d.\/-])9?\s?\d{4}-\d{4}\b(?![.\/-]\d)|\(0?\d{2}\)\s?9?\s?\d{4}\s\d{4}\b/g, '[telefone omitido]')
  .replace(/\b(?:RG|IDENTIDADE)\b(?:\s*(?:n[º°o.]*|:))?\s*\d[\dxX.\-]{4,13}/gi, m => `${m.split(/\s/)[0]} [omitido]`)
  .replace(/(?<![\d.\-])\d{3}[ .]?\d{3}[ .]?\d{3}\s?[-\u2010-\u2015\u2212\/ ]?\s?\d{2}(?![\d.\-])/g, '[número omitido]')
// Fim de frase: ponto ou ponto e vírgula seguido de espaço, fora de abreviação ("art.", "fls.", "S.A.", "LTDA.").
const RE_FIM_DE_FRASE = /(?<!\b(?:arts?|fls?|n|s|ltda|cia|dra?|sra?))(?<!\bS\.A)[.;](?=\s|$)/i

// O dispositivo fica no fim da decisão: de texto muito longo examina-se só o final.
const EXAMINADO = 40_000
function desfechoNoTexto(pub, polo) {
  const original = String(pub?.texto ?? '').normalize('NFC')
  const desloc = Math.max(0, original.length - EXAMINADO)
  const t = semCitacoes(plano(original.slice(desloc)))
  const achado = acharDesfecho(t)
  if (!achado) return null
  const [tipo, rotulo, m] = achado
  // O trecho vai até o fim da frase do dispositivo (no máximo 200 caracteres depois, sem cortar palavra ou
  // número ao meio): a qualificação das partes e o resto da decisão não precisam ficar guardados.
  const depois = desloc + m.index + m[0].length
  const resto = original.slice(depois, depois + 200)
  const fimDaFrase = RE_FIM_DE_FRASE.exec(resto)
  const corte = fimDaFrase ? fimDaFrase.index + 1 : depois + 200 >= original.length ? resto.length : Math.max(0, resto.search(/\s\S*$/))
  const inicio = desloc + Math.max(0, m.index - 60), fim = Math.min(original.length, depois + corte)
  const trecho = semDadosDeContato(`${inicio ? '…' : ''}${original.slice(inicio, fim).trim()}${fim < original.length ? '…' : ''}`)
  return { tipo, rotulo, paraOTitular: paraOTitular(tipo, polo), base: 'publicacao', data: pub.data ?? null, documento: pub.documento ?? pub.tipo ?? null, trecho }

}

function desfechoDe(publicacoes = [], ultimoMovimento = null, polo = null) {
  // As publicações vêm da mais recente para a mais antiga: vale a decisão mais recente que diga algo.
  // Recurso não provido não encerra a busca: a decisão que ele manteve, mais antiga, é o desfecho.
  let recurso = null
  for (const pub of publicacoes) {
    const d = desfechoNoTexto(pub, polo)
    if (!d) continue
    if (d.tipo === 'recurso_desprovido') { recurso ??= d; continue }
    return recurso ? { ...d, mantidaEmRecurso: true, recursoEm: recurso.data } : d
  }
  if (recurso) return recurso
  const nome = plano(ultimoMovimento?.nome)
  if (nome && !ANDAMENTO_FORA.test(nome)) {
    for (const [tipo, expressao] of POR_ANDAMENTO) {
      if (expressao.test(nome)) return { tipo, rotulo: ROTULO[tipo], paraOTitular: paraOTitular(tipo, polo), base: 'andamento', data: ultimoMovimento.data ?? null, documento: ultimoMovimento.nome }
    }
  }
  return null
}

// O que foi guardado é relido com desconfiança: só tipo conhecido, e cada campo só se for texto.
function desfechoGuardado(d, polo) {
  if (!d || typeof d !== 'object' || typeof d.tipo !== 'string' || !Object.hasOwn(ROTULO, d.tipo)) return null
  const txt = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null)
  return { tipo: d.tipo, rotulo: ROTULO[d.tipo], paraOTitular: paraOTitular(d.tipo, polo), base: d.base === 'andamento' ? 'andamento' : 'publicacao', data: txt(d.data, 10), documento: txt(d.documento, 80),
    ...(txt(d.trecho, 2000) ? { trecho: txt(d.trecho, 2000) } : {}), ...(d.mantidaEmRecurso === true ? { mantidaEmRecurso: true, recursoEm: txt(d.recursoEm, 10) } : {}) }
}

const mesAno = d => (/^\d{4}-\d{2}/.test(String(d ?? '')) ? `${String(d).slice(5, 7)}/${String(d).slice(0, 4)}` : null)
const dia = d => (/^\d{4}-\d{2}-\d{2}/.test(String(d ?? '')) ? String(d).slice(0, 10).split('-').reverse().join('/') : null)
const lista = (nomes, max = 3) => (nomes.length <= max ? nomes.join(', ') : `${nomes.slice(0, max).join(', ')} e mais ${nomes.length - max}`)

// processo: item da lista da fonte judicial; extra: o que os andamentos guardaram
// para ele; nomesDoTitular: grafias do titular (para achar quem é o outro lado).
function resumirProcessoEmTexto(processo, extra = {}, nomesDoTitular = []) {
  const meus = new Set(nomesDoTitular.map(chaveNome))
  const outros = (extra.partes ?? []).filter(x => x?.nome && !meus.has(chaveNome(x.nome)))
  const poloOposto = { Autor: 'Réu', Réu: 'Autor' }[processo.polo]
  const opostos = poloOposto ? outros.filter(x => x.polo === poloOposto) : []
  const contraparte = [...new Map((opostos.length ? opostos : outros).map(x => [chaveNome(x.nome), x.nome])).values()]
  // desfechoLido: achado na leitura de todas as publicações do processo (não só das guardadas).
  const lido = desfechoGuardado(extra.desfechoLido, processo.polo)
  const desfecho = lido ?? desfechoDe(extra.publicacoes, extra.ultimoMovimento, processo.polo)

  const classe = extra.classe ?? processo.classe
  const assuntos = (extra.assuntos ?? []).slice(0, 3)
  const orgao = extra.orgaoJulgador ?? processo.orgao
  const frases = []
  frases.push(`${classe || 'Processo'}${assuntos.length ? ` sobre ${assuntos.join('; ')}` : ''}${orgao ? `, em ${orgao}` : ''}${processo.tribunal ? ` (${processo.tribunal})` : ''}${mesAno(extra.ajuizadoEm) ? `, ajuizado em ${mesAno(extra.ajuizadoEm)}` : ''}.`)
  const papel = { Autor: 'é quem entrou com a ação (autor)', Réu: 'é quem está sendo processado (réu)' }[processo.polo] ?? `aparece como "${processo.polo || 'parte não identificada'}"`
  frases.push(`O titular ${papel}${contraparte.length ? `; do outro lado: ${lista(contraparte)}` : ''}.`)
  const situacao = { ativo: 'O processo está em andamento', encerrado: 'O processo está encerrado', indefinida: 'Não foi possível estimar se o processo está em andamento ou encerrado', nao_encontrado: 'O processo não foi localizado na base de andamentos do CNJ' }[extra.situacao]
  if (situacao) frases.push(`${situacao}${extra.ultimoMovimento?.nome ? `; último andamento${dia(extra.ultimoMovimento.data) ? ` em ${dia(extra.ultimoMovimento.data)}` : ''}: ${extra.ultimoMovimento.nome}` : ''}.`)
  if (desfecho) {
    const efeito = { favoravel: ', em princípio a favor do titular', desfavoravel: ', em princípio contra o titular', parcial: ', em parte para cada lado' }[desfecho.paraOTitular] ?? ''
    frases.push(`Desfecho estimado: ${desfecho.rotulo.toLowerCase()}${efeito}${dia(desfecho.data) ? ` (${desfecho.base === 'publicacao' ? 'decisão publicada' : 'andamento'} em ${dia(desfecho.data)})` : ''}${desfecho.mantidaEmRecurso ? ', mantida em recurso' : ''}.`)
  } else if ((extra.publicacoes ?? []).length) frases.push('As decisões publicadas lidas não trazem um desfecho reconhecível.')
  return { texto: frases.join(' '), contraparte: contraparte.slice(0, 10), ...(desfecho ? { desfecho } : {}) }
}

module.exports = { resumirProcessoEmTexto, desfechoDe }
