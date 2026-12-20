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
const soDigitos = n => String(n ?? '').replace(/\D/g, '')

// CPF em quatro grupos (3-3-3-2), com ponto, vírgula, espaço, barra, hífen ou
// travessão entre eles, ou colado. Cada grupo pode vir mascarado (***, XXX, ###).
// Não começa nem termina no meio de um número maior (processo, protocolo, valor).
const G = '(\\d{3}|[*X#]{3})'
// Hífens que os editores de texto trocam pelo comum (não separável, traço, travessão, sinal de menos).
const H = '\\-\\u00ad\\u2010-\\u2015\\u2212'
const RE_CPF = new RegExp(`(?<!\\d)(?<!\\d\\.)${G}(?: ?\\. ?|[ ,${H}])?${G}(?: ?\\. ?|[ ,${H}])?${G}(?:\\s?[${H}/.]\\s?| )?(\\d{2}|[*X#]{2})(?!\\d)`, 'g')
const RE_SEPARADORES = /^(?:\d{3}|[*X#]{3})([^\dX*#]*)(?:\d{3}|[*X#]{3})([^\dX*#]*)(?:\d{3}|[*X#]{3})([^\dX*#]*)(?:\d{2}|[*X#]{2})$/
const RE_HIFEN = new RegExp(`[${H}]`, 'g'), RE_TEM_PONTUACAO = new RegExp(`[./${H}]`)
// O número vale como CPF se vier pontuado ou rotulado ("CPF nº", "CPF/MF", "C.P.F.", "CPF do executado:",
// "CPFs: … e …"). O rótulo não vale quando entre ele e o número aparece outro tipo de dado (telefone, RG...).
// Rótulo: "CPF", "CPFs", "C.P.F.", "CIC" ou "Cadastro de Pessoas Físicas"; depois dele pode vir uma lista
// ("CPFs: … (João), … / … e …"), em que todos os itens herdam o rótulo.
// Cada item da lista tem a forma fixa de um CPF: uma classe solta de dígitos e separadores aqui tornava a
// busca exponencial (uma publicação com "10/11/12/..." depois de "CPF" travava o serviço).
const RE_ROTULO = /(?:C\.?P\.?FS?|\bCIC|CADASTRO\s+DE\s+PESSOAS\s+F.SICAS)(?![A-MO-Z]|N[^\u00ba\u00b0.])([^0-9]{0,60}(?:\d{3}[. ]?\d{3}[. ]?\d{3} ?[-\/\u2010-\u2015]? ?\d{2}(?:\s*\([^)]{0,40}\))?\s*(?:,|;|\/|E)\s*){0,30})$/
const RE_OUTRO_DADO = /\b(TELEFONE|TEL|CELULAR|FONE|WHATSAPP|RG|CNH|PIS|NIT|PROTOCOLO|CONTA[\s-]+(?:CORRENTE|N|NO|NUMERO|N.MERO|BANC.RIA|POUPAN.A)|RENAVAM|MATR.CULA|GUIA|N.O INFORMAD[OA])\b|[.;]\s+[^.;]*\bCONTA\b[^A-Z0-9]*$/
const rotulado = antes => { const m = RE_ROTULO.exec(antes); return Boolean(m) && !RE_OUTRO_DADO.test(m[1]) }
const CONTEXTO = 700
const DISTANCIA = 60
// Entre o nome e o CPF só pode haver uma fórmula de qualificação ("inscrita no
// CPF sob o nº", "portador do CPF/MF nº") ou pontuação. Outra palavra (outro
// nome, "EXECUTADO", "ADVOGADO", um sobrenome a mais) ou um ponto final antes
// de "CPF" quebram a ligação: o CPF é de outra pessoa ou de outra frase.
function ligado(entre) {
  const i = entre.search(/\bCPF\b/)
  const antes = i < 0 ? entre : entre.slice(0, i), depois = i < 0 ? '' : entre.slice(i + 3)
  if (/[.;]/.test(antes)) return false
  const palavras = t => t.split(/[^A-Z0-9]+/).filter(Boolean)
  if (!/^((INSCRITO|INSCRITA)( A)? NO|(PORTADOR|PORTADORA)( A)? DO|TITULAR DO|JA QUALIFICAD[OA]( A)?( NOS AUTOS)?)?$/.test(palavras(antes).join(' '))) return false
  return palavras(depois).every(p => ['MF', 'ME', 'CNPJ', 'SOB', 'O', 'N', 'NO', 'NUMERO', 'DE'].includes(p))
}
// Palavra colada antes do nome. Papel processual ("RÉU FULANO", "em face de
// FULANO") não muda de quem é o nome; qualquer outra faz dele parte de um nome
// maior ("ANA FULANA") ou o liga a outra pessoa ("filho de FULANO, CPF...").
const PAPEIS = new Set(('AUTOR AUTORA REU RE EXEQUENTE EXECUTADO EXECUTADA REQUERENTE REQUERIDO REQUERIDA RECLAMANTE RECLAMADO RECLAMADA IMPETRANTE IMPETRADO IMPETRADA ' +
  'APELANTE APELADO APELADA AGRAVANTE AGRAVADO AGRAVADA EMBARGANTE EMBARGADO EMBARGADA RECORRENTE RECORRIDO RECORRIDA INTERESSADO INTERESSADA PARTE DEVEDOR DEVEDORA ' +
  'CREDOR CREDORA INTIMADO INTIMADA SR SRA SENHOR SENHORA FACE CONTRA DESFAVOR BENS TITULARIDADE NOME SE').split(' '))
const PARTICULAS = new Set(['DE', 'DA', 'DO', 'POR', 'A', 'O', 'AO', 'PARA'])
function nomeIsolado(t, inicio) {
  const antes = t.slice(Math.max(0, inicio - 60), inicio)
  const m = antes.match(/([A-Z]+)[\s-]+$/)
  if (!m) return true
  if (PAPEIS.has(m[1])) return true
  if (!PARTICULAS.has(m[1])) return false
  const m2 = antes.slice(0, m.index).match(/([A-Z]+)[\s-]+$/)
  return !m2 || PAPEIS.has(m2[1])
}

// Compara um CPF lido do texto (grupos, mascarados ou não) com o do titular.
function compararCpf(grupos, cpf, original, antes) {
  const doTitular = [cpf.slice(0, 3), cpf.slice(3, 6), cpf.slice(6, 9), cpf.slice(9)]
  // Formas que são valor, protocolo ou tabela, e não CPF: separadores misturados ("111.444 777.35"), ponto só
  // antes dos dois últimos dígitos ("111444777.35", "111,444,777.35") e traço solto depois de nove dígitos colados.
  const seps = RE_SEPARADORES.exec(original)
  if (seps) {
    const [k1, k2, k3] = seps.slice(1).map(x => x.trim().replace(RE_HIFEN, '-'))
    // Com o rótulo "CPF" logo antes, um ponto faltando ("529.982247-25") não desqualifica o número.
    if ((k1 !== k2 && !rotulado(antes)) || (k3 === '.' && k1 !== '.') || (seps[1] === '' && /\s/.test(seps[3]))) return null
  }
  // Sem pontuação e sem "CPF" antes pode ser telefone, conta ou protocolo (1 em 100 números ao acaso tem
  // dígito verificador de CPF): não conta, nem a favor nem contra. Vale também para o número mascarado.
  if (!(RE_TEM_PONTUACAO.test(original) || rotulado(antes))) return null
  const visiveis = grupos.map((g, i) => (/^\d/.test(g) ? i : -1)).filter(i => i >= 0)
  if (!visiveis.length) return null
  if (visiveis.length === 4) {
    const d = grupos.join('')
    return d === cpf ? 'completo' : normalizarCpf(d) ? 'outro' : null
  }
  if (visiveis.length < 2) return null // *** .***.***-25: pouco para afirmar algo
  return visiveis.every(i => grupos[i] === doTitular[i]) ? 'parcial' : 'outro'
}

// Nome como aparece nos textos: palavras do nome na ordem, partículas
// (de, da, dos...) opcionais, sem estar grudado em outra palavra.
function padraoDoNome(nome) {
  const palavras = chaveNome(nome).split(' ').filter(Boolean)
  if (palavras.length < 2) return null
  return new RegExp(`(?<![A-Z])${palavras.join("\\s+(?:(?:DE|DA|DO|DOS|DAS|E|D)[\\s']+)?")}(?![A-Z])`, 'g')
}

function sinaisNoTexto(textos, cpf, nomes) {
  let completo = false, parcial = false, outro = false
  const padroes = [...new Map(nomes.map(n => [chaveNome(n), padraoDoNome(n)])).values()].filter(Boolean)
  for (const bruto of textos) {
    // O hífen condicional (invisível, vem de editores de texto) é retirado antes de procurar.
    const t = semAcento(bruto).replace(/\u00ad/g, '').replace(/C\.P\.F\.?/g, 'CPF')
    const achados = []
    for (const m of t.matchAll(RE_CPF)) {
      const tipo = compararCpf([m[1], m[2], m[3], m[4]], cpf, m[0], t.slice(Math.max(0, m.index - CONTEXTO), m.index))
      if (!tipo) continue
      if (tipo === 'completo') completo = true
      if (tipo === 'parcial') parcial = true
      achados.push({ pos: m.index, tipo })
    }
    if (!achados.some(a => a.tipo === 'outro')) continue
    for (const p of padroes) {
      let k = 0 // achados e ocorrências do nome vêm em ordem: um índice só, sem voltar ao início
      for (const m of t.matchAll(p)) {
        const depois = m.index + m[0].length
        while (k < achados.length && achados[k].pos < depois) k++
        const primeiro = achados[k]
        if (!primeiro || primeiro.pos - depois > DISTANCIA || primeiro.tipo !== 'outro') continue
        if (nomeIsolado(t, m.index) && ligado(t.slice(depois, primeiro.pos))) outro = true
      }
    }
  }
  return { cpfNoTexto: completo ? 'completo' : parcial ? 'parcial' : null, outroCpfJuntoAoNome: outro && !completo }
}

// Para o texto que fica guardado: CPF completo que não é o do titular é de
// terceiro e não precisa ficar.
function ocultarCpfsDeTerceiros(texto, cpf) {
  return String(texto ?? '').replace(/\u00ad/g, '').replace(RE_CPF, (m, a, b, c, d, pos, tudo) => {
    const tipo = compararCpf([a, b, c, d], cpf, m, tudo.slice(Math.max(0, pos - CONTEXTO), pos).toUpperCase())
    return tipo === 'outro' && /^\d/.test(a) && /^\d/.test(d) ? '[CPF omitido]' : m
  })
}

// Parte contrária sem o tipo societário, para "BANCO UM S.A." e "Banco Um SA" serem a mesma.
const chaveParte = nome => chaveNome(nome).replace(/\b(S A|SA|LTDA|ME|EPP|EIRELI|CIA|COMPANHIA|SOCIEDADE ANONIMA|LIMITADA)\b/g, ' ').replace(/\s+/g, ' ').trim()

// processos: lista da fonte judicial; enriquecidos: { numero: { partes?, advogados?, cpfNoTexto?, outroCpfJuntoAoNome? } };
// decisoes: { numero: { decisao: 'titular' } } (revisão); nomes: grafias do titular;
// declarados: números que o titular declarou no termo (null = não houve declaração).
function avaliarIdentidades(processos, enriquecidos = {}, decisoes = {}, nomes = [], declarados = null) {
  // Os números chegam com ou sem máscara conforme o fornecedor: compara-se pelos dígitos.
  const porDigitos = objeto => new Map(Object.entries(objeto ?? {}).map(([n, v]) => [soDigitos(n), v]))
  const dados = porDigitos(enriquecidos), decididos = porDigitos(decisoes)
  const listaDeclarada = declarados?.length ? new Set(declarados.map(soDigitos)) : null
  const doTitular = new Set(nomes.map(chaveNome).filter(Boolean))
  const porNumero = new Map()
  for (const p of processos) {
    const d = soDigitos(p.numeroCnj)
    const e = dados.get(d) ?? {}
    const v = porNumero.get(d) ?? { sinais: [], e, numeros: new Set() }
    const por = s => { if (!v.sinais.includes(s)) v.sinais.push(s) }
    v.numeros.add(p.numeroCnj)
    if ((p.identificadoPor ?? 'cpf') === 'cpf') por('identificado_por_cpf')
    if (listaDeclarada?.has(d) || p.identificadoPor === 'declaracao') por('declarado_pelo_titular')
    if (decididos.get(d)?.decisao === 'titular') por('conferido_na_revisao')
    if (e.cpfNoTexto === 'completo') por('cpf_no_texto')
    if (e.cpfNoTexto === 'parcial') por('cpf_parcial_no_texto')
    if (e.outroCpfJuntoAoNome) por('outro_cpf_junto_ao_nome')
    porNumero.set(d, v)
  }
  const CONFIRMA = ['identificado_por_cpf', 'declarado_pelo_titular', 'conferido_na_revisao', 'cpf_no_texto']
  const confirmado = v => v.sinais.some(s => CONFIRMA.includes(s))
  const contrarias = e => new Set((e.partes ?? []).filter(x => !doTitular.has(chaveNome(x.nome))).map(x => chaveParte(x.nome)).filter(Boolean))
  // Advogado em comum com processo confirmado. O DJEN não diz de qual parte é o
  // advogado: só conta quando os dois processos têm parte contrária conhecida e
  // nenhuma em comum (senão o advogado pode ser dela, do mesmo banco p. ex.).
  // Continua sendo indício: advogado de massa atende réus diferentes.
  const confirmados = [...porNumero.values()].filter(confirmado)
  for (const v of porNumero.values()) {
    if (confirmado(v) || !v.e.advogados?.length) continue
    const minhas = contrarias(v.e)
    if (!minhas.size) continue
    for (const c of confirmados) {
      const comum = (c.e.advogados ?? []).find(a => v.e.advogados.some(b => b.oab === a.oab))
      const delas = contrarias(c.e)
      if (!comum || !delas.size || [...delas].some(k => minhas.has(k))) continue
      v.sinais.push('advogado_em_comum')
      v.advogadoEmComum = { nome: comum.nome, oab: comum.oab, com: [...c.numeros][0] }
      break
    }
  }
  const saida = {}
  for (const v of porNumero.values()) {
    const conclusao = confirmado(v) ? 'confirmado'
      : v.sinais.includes('outro_cpf_junto_ao_nome') ? 'homonimo_provavel'
      : v.sinais.some(s => ['cpf_parcial_no_texto', 'advogado_em_comum'].includes(s)) ? 'provavel' : 'sem_sinal'
    const identidade = { conclusao, sinais: v.sinais, ...(v.advogadoEmComum ? { advogadoEmComum: v.advogadoEmComum } : {}),
      // Houve declaração e este processo ficou de fora dela: pode ser omissão ou homônimo.
      ...(listaDeclarada && !v.sinais.includes('declarado_pelo_titular') ? { naoDeclarado: true } : {}) }
    for (const numero of v.numeros) saida[numero] = identidade
  }
  return saida
}

module.exports = { sinaisNoTexto, avaliarIdentidades, ocultarCpfsDeTerceiros, soDigitos }
