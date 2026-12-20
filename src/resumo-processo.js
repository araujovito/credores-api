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
// Citações (ementa, sentença transcrita) não são a decisão: viram espaços, no mesmo comprimento.
const semCitacoes = t => t.replace(/"[^"]{0,1500}"|\u201c[^\u201d]{0,1500}\u201d/g, m => ' '.repeat(m.length))

// Pedaços das expressões. X: qualquer coisa dentro da mesma frase (o ponto de "art. 487" e de número não a encerra).
const X = '(?:[^.;]|(?<=\\d)\\.(?=\\d)|(?<=\\bART)\\.)'
// "JULGO", "julgar" (dispositivo trabalhista e de acórdão), com fundamento intercalado entre vírgulas.
const J = `\\b(?:JULGO|JULGAR|JULGA-SE)\\b(?:,${X}{0,120}?,)?\\s+`
// O verbo é exigido: "sob pena de extinção, art. 485" num despacho não extingue nada.
const EXT = '\\b(?:(?:JULGO|DECLARO)\\s+EXTINT[AO]|EXTINGO)\\b'
// "JULGO PROCEDENTES os embargos / a impugnação / a reconvenção": o objeto é um incidente, não o pedido da ação.
const NAO_INCIDENTE = '(?!\\s+(?:OS?|AS?)\\s+(?:PRESENTES?\\s+)?(?:EMBARGOS|IMPUGNACAO|RECONVENCAO|PEDIDO\\s+CONTRAPOSTO|PEDIDO\\s+RECONVENCIONAL|EXCECAO|INCIDENTE|DENUNCIACAO|OPOSICAO))'
const re = fonte => new RegExp(fonte)

// Na ordem em que são testados: o mais específico primeiro.
const DESFECHOS = [
  ['acordo', 'Acordo homologado', re('(?<!\\bNAO\\s)(?<!\\bDEIXO\\s+DE\\s)\\bHOMOLOGO\\b(?![^.;]{0,90}?\\b(?:CALCULOS?|LAUDO|PROJETO|CONTAS?|DESISTENCIA|RENUNCIA)\\b)[^.;]{0,90}?\\b(?:ACORDO|TRANSACAO|CONCILIACAO|AUTOCOMPOSICAO)\\b')],
  ['desistencia', 'Desistência homologada', re('(?<!\\bNAO\\s)\\bHOMOLOGO\\b[^.;]{0,60}?\\bDESISTENCIA\\b(?!\\s+D[OA]S?\\s+(?:RECURSO|APELACAO|AGRAVO|EMBARGOS|PRAZO|OITIVA|TESTEMUNHAS?|PROVA|PERICIA|DEPOIMENTO))')],
  // Dois pedidos (principal e contraposto, reconvenção, embargos) com resultados opostos: não dá para dizer o lado.
  ['misto', 'Pedidos julgados em sentidos diferentes', re(`${J}(?:TOTALMENTE\\s+)?PROCEDENTES?\\b${X}{0,160}?\\bIMPROCEDENTES?\\b|${J}(?:TOTALMENTE\\s+)?IMPROCEDENTES?\\b${X}{0,160}?\\bPROCEDENTES?\\b`)],
  ['procedente_em_parte', 'Pedido procedente em parte', re(`${J}(?:PARCIALMENTE\\s+PROCEDENTES?|PROCEDENTES?,?\\s+EM\\s+PARTE)|\\bPROCEDENTES?\\s+EM\\s+PARTE\\s+OS?\\s+PEDIDOS?`)],
  ['improcedente', 'Pedido improcedente', re(`${J}(?:TOTALMENTE\\s+)?IMPROCEDENTES?\\b${NAO_INCIDENTE}`)],
  ['procedente', 'Pedido procedente', re(`${J}(?:TOTALMENTE\\s+)?PROCEDENTES?\\b${NAO_INCIDENTE}`)],
  ['execucao_extinta', 'Execução extinta', re(`${EXT}\\s+(?:A\\s+|O\\s+)?(?:PRESENTE\\s+)?(?:EXECUCAO|CUMPRIMENTO\\s+DE\\s+SENTENCA|FEITO\\s+EXECUTIVO)|${EXT}[^.;]{0,120}?\\bART(?:IGO)?S?\\.?\\s*92[45]\\b`)],
  ['extinto_sem_merito', 'Extinto sem julgamento do mérito', re(`${EXT}(?![^.;]{0,80}?\\b(?:EM\\s+RELACAO\\s+A|QUANTO\\s+A|SOMENTE\\s+EM|APENAS\\s+EM)\\b)[^.;]{0,160}?(?:SEM\\s+(?:RESOLUCAO|JULGAMENTO|EXAME|APRECIACAO)\\s+D[EO]\\s+MERITO|\\bART(?:IGO)?S?\\.?\\s*485\\b)`)],
  // Recurso: por último. Provido muda a decisão anterior (não se desce até ela); desprovido a mantém.
  ['recurso_provido', 'Recurso provido (a decisão anterior foi alterada)', re('\\b(?:DOU|DAR|DA-SE|DEU|DERAM)(?:-LHE|-SE)?\\s+(?:PARCIAL\\s+)?PROVIMENTO\\b')],
  ['recurso_desprovido', 'Recurso não provido (a decisão anterior foi mantida)', re('\\b(?:NEGO|NEGAR|NEGA-SE|NEGOU|NEGARAM)(?:-LHE|-SE)?\\s+PROVIMENTO\\b')],
]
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
  if (tipo === 'procedente') return autor ? 'favoravel' : 'desfavoravel'
  if (tipo === 'improcedente') return autor ? 'desfavoravel' : 'favoravel'
  if (tipo === 'procedente_em_parte') return 'parcial'
  return 'indefinido'
}

// Do trecho guardado saem e-mail, telefone, RG e qualquer sequência de 11 dígitos (CPF sem pontuação, de quem
// for): ele serve para mostrar a decisão, não para identificar pessoas.
const semDadosDeContato = t => t
  .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[e-mail omitido]')
  .replace(/\(?\b\d{2}\)?\s?9?\d{4}[-\s]\d{4}\b/g, '[telefone omitido]')
  .replace(/\bRG\b[^0-9]{0,15}[\dxX.\-]{5,14}/gi, 'RG [omitido]')
  .replace(/(?<![\d.\-])\d{3}[ .]?\d{3}[ .]?\d{3}[ -]?\d{2}(?![\d.\-])/g, '[número omitido]')

// O dispositivo fica no fim da decisão: de texto muito longo examina-se só o final.
const EXAMINADO = 40_000
function desfechoNoTexto(pub, polo) {
  const original = String(pub?.texto ?? '').normalize('NFC')
  const desloc = Math.max(0, original.length - EXAMINADO)
  const t = semCitacoes(plano(original.slice(desloc)))
  for (const [tipo, rotulo, expressao] of DESFECHOS) {
    const m = expressao.exec(t)
    if (!m) continue
    // O trecho vai até o fim da frase do dispositivo (no máximo 200 caracteres depois): a qualificação das
    // partes e o resto da decisão não precisam ficar guardados.
    const depois = desloc + m.index + m[0].length
    const fimDaFrase = /(?<!\bart)(?<!\d)[.;](?=\s|$)/i.exec(original.slice(depois, depois + 200))
    const inicio = desloc + Math.max(0, m.index - 60), fim = Math.min(original.length, fimDaFrase ? depois + fimDaFrase.index + 1 : depois + 200)
    const trecho = semDadosDeContato(`${inicio ? '…' : ''}${original.slice(inicio, fim).trim()}${fim < original.length ? '…' : ''}`)
    return { tipo, rotulo, paraOTitular: paraOTitular(tipo, polo), base: 'publicacao', data: pub.data ?? null, documento: pub.documento ?? pub.tipo ?? null, trecho }
  }
  return null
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
