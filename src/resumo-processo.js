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

// Mesmo comprimento do original (um caractere por caractere), sem acento e em
// maiúsculas: a posição achada aqui vale no texto original.
const plano = t => Array.from(String(t ?? ''), c => (c.normalize('NFD')[0] || c).toUpperCase()[0] || c).join('')

// Na ordem em que são testados: o mais específico primeiro.
const DESFECHOS = [
  ['acordo', 'Acordo homologado', /HOMOLOG[OA]\w*[^.]{0,80}?(ACORDO|TRANSACAO|CONCILIACAO)/],
  ['desistencia', 'Desistência homologada', /HOMOLOG[OA]\w*[^.]{0,60}?DESISTENCIA/],
  ['procedente_em_parte', 'Pedido procedente em parte', /JULGO\s+(PARCIALMENTE\s+PROCEDENTES?|PROCEDENTES?,?\s+EM\s+PARTE)|PROCEDENTES?\s+EM\s+PARTE\s+OS?\s+PEDIDOS?/],
  ['improcedente', 'Pedido improcedente', /JULGO\s+(TOTALMENTE\s+)?IMPROCEDENTES?/],
  ['procedente', 'Pedido procedente', /JULGO\s+(TOTALMENTE\s+)?PROCEDENTES?/],
  ['execucao_extinta', 'Execução extinta', /(JULGO\s+)?EXTINT[AO]\s+(A\s+|O\s+)?(PRESENTE\s+)?(EXECUCAO|CUMPRIMENTO\s+DE\s+SENTENCA)|ART(IGO)?\.?\s*924/],
  ['extinto_sem_merito', 'Extinto sem julgamento do mérito', /SEM\s+(RESOLUCAO|JULGAMENTO|EXAME|APRECIACAO)\s+D[EO]\s+MERITO|ART(IGO)?\.?\s*485/],
]
// Nome do último andamento do DataJud, quando não há texto publicado.
const POR_ANDAMENTO = [
  ['acordo', /HOMOLOGACAO DE TRANSACAO|ACORDO/], ['desistencia', /DESISTENCIA/], ['procedente_em_parte', /PROCEDENCIA EM PARTE/],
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

function desfechoDe(publicacoes = [], ultimoMovimento = null, polo = null) {
  // As publicações vêm da mais recente para a mais antiga: vale a decisão mais recente que diga algo.
  for (const pub of publicacoes) {
    const t = plano(pub?.texto)
    for (const [tipo, rotulo, re] of DESFECHOS) {
      const m = re.exec(t)
      if (!m) continue
      const inicio = Math.max(0, m.index - 60), fim = Math.min(t.length, m.index + m[0].length + 200, 100_000)
      const trecho = `${inicio ? '…' : ''}${String(pub.texto).slice(inicio, fim).trim()}${fim < t.length ? '…' : ''}`
      return { tipo, rotulo, paraOTitular: paraOTitular(tipo, polo), base: 'publicacao', data: pub.data ?? null, documento: pub.documento ?? pub.tipo ?? null, trecho }
    }
  }
  const nome = plano(ultimoMovimento?.nome)
  for (const [tipo, re] of POR_ANDAMENTO) {
    if (nome && re.test(nome)) return { tipo, rotulo: ROTULO[tipo], paraOTitular: paraOTitular(tipo, polo), base: 'andamento', data: ultimoMovimento.data ?? null, documento: ultimoMovimento.nome }
  }
  return null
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
  const lido = extra.desfechoLido && Object.hasOwn(ROTULO, extra.desfechoLido.tipo) ? { ...extra.desfechoLido, paraOTitular: paraOTitular(extra.desfechoLido.tipo, processo.polo) } : null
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
    frases.push(`Desfecho estimado: ${desfecho.rotulo.toLowerCase()}${efeito}${dia(desfecho.data) ? ` (${desfecho.base === 'publicacao' ? 'decisão publicada' : 'andamento'} em ${dia(desfecho.data)})` : ''}.`)
  } else if ((extra.publicacoes ?? []).length) frases.push('As decisões publicadas lidas não trazem um desfecho reconhecível.')
  return { texto: frases.join(' '), contraparte: contraparte.slice(0, 10), ...(desfecho ? { desfecho } : {}) }
}

module.exports = { resumirProcessoEmTexto, desfechoDe }
