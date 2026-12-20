'use strict'
// Sinais de que um processo achado só pelo nome é (ou não é) do titular.
//
// A busca por nome traz homônimos. Três fontes de evidência, nenhuma delas
// prova sozinha, exceto as duas primeiras de "confirmado":
//   confirmado         identificado pelo CPF na origem; declarado pelo próprio
//                      titular no termo; CPF completo do titular no texto de uma
//                      publicação do processo; ou conferido por uma pessoa na revisão.
//   provavel           CPF mascarado compatível no texto (***.456.789-**), ou
//                      advogado em comum com um processo confirmado.
//   homonimo_provavel  junto do nome aparece o CPF de outra pessoa.
//   sem_sinal          nada a favor nem contra: decide quem revisa.
// CPFs de terceiros lidos no texto não são guardados: só o resultado da comparação.

const { normalizarCpf, chaveNome } = require('./cpf')

const semAcento = t => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
// 123.456.789-09, 12345678909 e as formas mascaradas (***.456.789-**, XXX.456.789-XX).
const RE_CPF = /(?<![\d.*X-])(\d{3}|[*X]{3})\.?(\d{3})\.?(\d{3})-?(\d{2}|[*X]{2})(?![\d*X])/g
const DISTANCIA = 100 // caracteres entre o fim do nome e o CPF para valer como "junto do nome"

function sinaisNoTexto(textos, cpf, nomes) {
  let completo = false, parcial = false, outro = false
  const padroes = [...new Set(nomes.map(n => semAcento(n).replace(/[^A-Z ]/g, ' ').trim().split(/\s+/).filter(Boolean).join('\\s+')).filter(p => p.includes('\\s+')))].map(p => new RegExp(p, 'g'))
  for (const bruto of textos) {
    const t = semAcento(bruto)
    const achados = []
    for (const m of t.matchAll(RE_CPF)) {
      const inicio = /^\d/.test(m[1]) ? m[1] : null, fim = /^\d/.test(m[4]) ? m[4] : null
      let tipo
      if (inicio && fim) {
        const d = normalizarCpf(m[1] + m[2] + m[3] + m[4])
        if (!d) continue // 11 dígitos que não são CPF (protocolo, telefone)
        tipo = d === cpf ? 'completo' : 'outro'
      } else {
        const bate = m[2] + m[3] === cpf.slice(3, 9) && (!inicio || inicio === cpf.slice(0, 3)) && (!fim || fim === cpf.slice(9))
        tipo = bate ? 'parcial' : 'outro'
      }
      if (tipo === 'completo') completo = true
      if (tipo === 'parcial') parcial = true
      achados.push({ pos: m.index, tipo })
    }
    for (const p of padroes) {
      for (const m of t.matchAll(p)) {
        const depois = m.index + m[0].length
        const primeiro = achados.find(a => a.pos >= depois && a.pos - depois <= DISTANCIA)
        if (primeiro?.tipo === 'outro') outro = true
      }
    }
  }
  return { cpfNoTexto: completo ? 'completo' : parcial ? 'parcial' : null, outroCpfJuntoAoNome: outro && !completo }
}

// processos: lista da fonte judicial; enriquecidos: { numero: { partes?, advogados?, cpfNoTexto?, outroCpfJuntoAoNome? } };
// decisoes: { numero: { decisao: 'titular' } } (revisão); nomes: grafias do titular;
// declarados: números que o titular declarou no termo (null = não houve declaração).
function avaliarIdentidades(processos, enriquecidos = {}, decisoes = {}, nomes = [], declarados = null) {
  const listaDeclarada = declarados?.length ? new Set(declarados) : null
  const doTitular = new Set(nomes.map(chaveNome).filter(Boolean))
  const porNumero = new Map()
  for (const p of processos) {
    const e = enriquecidos[p.numeroCnj] ?? {}
    const sinais = porNumero.get(p.numeroCnj)?.sinais ?? []
    const por = s => { if (!sinais.includes(s)) sinais.push(s) }
    if ((p.identificadoPor ?? 'cpf') === 'cpf') por('identificado_por_cpf')
    if (listaDeclarada?.has(p.numeroCnj) || p.identificadoPor === 'declaracao') por('declarado_pelo_titular')
    if (decisoes[p.numeroCnj]?.decisao === 'titular') por('conferido_na_revisao')
    if (e.cpfNoTexto === 'completo') por('cpf_no_texto')
    if (e.cpfNoTexto === 'parcial') por('cpf_parcial_no_texto')
    if (e.outroCpfJuntoAoNome) por('outro_cpf_junto_ao_nome')
    porNumero.set(p.numeroCnj, { sinais, e })
  }
  const CONFIRMA = ['identificado_por_cpf', 'declarado_pelo_titular', 'conferido_na_revisao', 'cpf_no_texto']
  const confirmado = v => v.sinais.some(s => CONFIRMA.includes(s))
  const outrasPartes = e => new Set((e.partes ?? []).map(x => chaveNome(x.nome)).filter(k => k && !doTitular.has(k)))
  // Advogado em comum com processo confirmado. O DJEN não diz de qual parte é o
  // advogado: se os dois processos têm a mesma parte contrária (o mesmo banco,
  // p. ex.), o advogado pode ser dela, e o sinal não conta.
  const confirmados = [...porNumero].filter(([, v]) => confirmado(v))
  for (const v of porNumero.values()) {
    if (confirmado(v) || !v.e.advogados?.length) continue
    const contrarias = outrasPartes(v.e)
    for (const [outroNumero, c] of confirmados) {
      const comum = (c.e.advogados ?? []).find(a => v.e.advogados.some(b => b.oab === a.oab))
      if (!comum || !c.e.partes?.length || !v.e.partes?.length) continue
      if ([...outrasPartes(c.e)].some(k => contrarias.has(k))) continue
      v.sinais.push('advogado_em_comum')
      v.advogadoEmComum = { nome: comum.nome, oab: comum.oab, com: outroNumero }
      break
    }
  }
  const saida = {}
  for (const [numero, v] of porNumero) {
    const conclusao = confirmado(v) ? 'confirmado'
      : v.sinais.includes('outro_cpf_junto_ao_nome') ? 'homonimo_provavel'
      : v.sinais.some(s => ['cpf_parcial_no_texto', 'advogado_em_comum'].includes(s)) ? 'provavel' : 'sem_sinal'
    saida[numero] = { conclusao, sinais: v.sinais, ...(v.advogadoEmComum ? { advogadoEmComum: v.advogadoEmComum } : {}),
      // Houve declaração e este processo ficou de fora dela: pode ser omissão ou homônimo.
      ...(listaDeclarada && !v.sinais.includes('declarado_pelo_titular') ? { naoDeclarado: true } : {}) }
  }
  return saida
}

module.exports = { sinaisNoTexto, avaliarIdentidades }
