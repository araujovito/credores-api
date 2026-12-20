'use strict'
const { sha256 } = require('./cripto')
// DJEN — Diário de Justiça Eletrônico Nacional (CNJ), API pública de
// comunicações processuais: https://comunicaapi.pje.jus.br/swagger/djen.yml
//
// Busca publicações pelo nome da parte. Gratuita e sem chave, mas:
// - traz nome e polo da parte, NUNCA o CPF: todo processo achado aqui é
//   "identificado por nome" e exige conferência de homônimo;
// - só tem o que foi publicado no diário (no RJ, a partir de 2024/2025);
// - limita 20 requisições por janela, por IP (HTTP 429: esperar 1 minuto).
//   Não há nova tentativa automática nem uso de outros IPs para contornar.
//
// Justiça do Trabalho: a Resolução CNJ 121/2010 (art. 4º, § 1º, II) restringe a
// consulta pública dos tribunais do trabalho a número, advogado e OAB, para
// evitar listas de quem processou empregador. O DJEN, porém, responde a busca
// por nome também nos TRTs, e este módulo não a recusa: decisão dos
// responsáveis pelo projeto em 20/12/2026 (finalidade: situação de um credor,
// com termo do titular; não é seleção de pessoal). Só entra na busca o
// tribunal listado na configuração. Ver docs/JURIDICO.md, item 15.
const { sinaisNoTexto, ocultarCpfsDeTerceiros } = require('./identidade')
const { desfechoDe } = require('./resumo-processo')
const { analisarNumeroCnj } = require('./datajud')
const { exigirUrlSegura, requisitar, lerJson } = require('./fornecedores/http')
const { ErroFonte } = require('./fornecedores/contrato')
const { chaveNome } = require('./cpf')

const POLOS = { A: 'Autor', P: 'Réu' }
// O polo vem de terceiros: só vale chave própria da tabela ("constructor" não é polo).
const poloDe = p => (typeof p === 'string' && Object.hasOwn(POLOS, p) ? POLOS[p] : 'Não identificado')
const texto = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

function exigirTribunaisPermitidos(lista) {
  for (const t of lista) if (!/^[A-Z0-9-]{2,10}$/.test(t)) throw new Error(`Tribunal inválido para o DJEN: ${t}`)
  return lista
}

// Texto de publicação -> texto puro. O conteúdo vem da rede: a limpeza é linear
// (sem expressão nem busca repetida que possa travar com entrada malformada), decodifica entidades
// uma vez só, tira caracteres de controle e não deixa nada com cara de marcação.
const ACENTOS = { acute: '\u0301', grave: '\u0300', circ: '\u0302', tilde: '\u0303', cedil: '\u0327', uml: '\u0308' }
const ENTIDADES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ordm: 'º', ordf: 'ª', sect: '§', deg: '°', ndash: '–', mdash: '—', laquo: '«', raquo: '»', hellip: '…', bull: '•', middot: '·', copy: '©', reg: '®', euro: '€', frac12: '½' }
const MAX_BRUTO = 200_000
function semBlocos(s, tag) {
  // Remove <script>…</script> e <style>…</style> por busca simples (linear).
  const partes = []
  let pos = 0, semFechamento = false
  const baixo = s.toLowerCase()
  for (;;) {
    const ini = baixo.indexOf(`<${tag}`, pos)
    if (ini < 0) { partes.push(s.slice(pos)); return partes.join('') }
    // Depois da primeira abertura sem fechamento não há mais fechamento adiante: não procurar de novo (senão fica quadrático).
    const fim = semFechamento ? -1 : baixo.indexOf(`</${tag}`, ini)
    if (fim < 0) semFechamento = true
    partes.push(s.slice(pos, ini), ' ')
    // Sem fechamento: sai só a abertura; o texto que vem depois continua valendo.
    if (fim < 0) { pos = ini + tag.length + 1; continue }
    const fecha = baixo.indexOf('>', fim)
    pos = fecha < 0 ? s.length : fecha + 1
  }
}
function limparTexto(bruto) {
  let s = String(bruto ?? '').slice(0, MAX_BRUTO)
  s = semBlocos(semBlocos(s, 'script'), 'style')
  s = s.replace(/<\/?(?:br|p|div|tr|li|h[1-6])\b[^<>]*>/gi, '\n').replace(/<\/?[a-zA-Z][^<>]*>/g, ' ')
  s = s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,10});/gi, (tudo, e) => {
    if (e[0] === '#') {
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))
      return n > 0 && n <= 0x10FFFF && !(n >= 0xD800 && n <= 0xDFFF) ? String.fromCodePoint(n) : ' '
    }
    const acento = e.match(/^([a-z])(acute|grave|circ|tilde|cedil|uml)$/i)
    if (acento) return (acento[1] + ACENTOS[acento[2].toLowerCase()]).normalize('NFC')
    return Object.hasOwn(ENTIDADES, e.toLowerCase()) ? ENTIDADES[e.toLowerCase()] : tudo
  })
  // Controles, marcas de direção de texto e o que sobrar com cara de tag (vindo de entidade).
  s = s.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069\u00a0]/g, ' ').replace(/<(?=[a-zA-Z/!?])/g, '‹')
  return s.replace(/ +/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim()
}

function criarDjen(env = {}) {
  const base = exigirUrlSegura(env.DJEN_URL || 'https://comunicaapi.pje.jus.br', 'DJEN_URL')
  const maxPaginas = Number(env.DJEN_MAX_PAGINAS || 3)
  if (!Number.isInteger(maxPaginas) || maxPaginas < 1 || maxPaginas > 10) throw new Error('DJEN_MAX_PAGINAS deve ser inteiro entre 1 e 10')

  // Devolve { completo, processos } só com as publicações em que um
  // destinatário tem o nome procurado (acentos, caixa e partículas ignorados).
  // A busca do DJEN é aproximada: os demais nomes são descartados em memória.
  // aceitos: outras grafias do mesmo titular (ex.: nome do termo e da Receita).
  // tetoPaginas: quem chama com mais de uma grafia divide as páginas, para não gastar a janela de 20 requisições só na busca.
  const SIGLA_DO_DIARIO = { 'TRE-DF': 'TRE-DFT' }
  const SUPERIORES = new Set(['STF', 'STJ', 'TST', 'TSE', 'STM', 'CNJ', 'CJF', 'CSJT', 'TNU'])
  async function buscarPorNome(nome, tribunal, { signal, aceitos = [], tetoPaginas = maxPaginas } = {}) {
    exigirTribunaisPermitidos([tribunal])
    if (chaveNome(nome).split(' ').length < 2) throw new ErroFonte('nome_insuficiente')
    const alvos = new Set([nome, ...aceitos].map(chaveNome).filter(c => c.split(' ').length >= 2))
    const processos = new Map()
    let pagina = 1, completo = false, lidos = 0
    const vistos = new Set()
    while (pagina <= Math.min(maxPaginas, Math.max(1, tetoPaginas))) {
      const url = new URL('/api/v1/comunicacao', base)
      url.searchParams.set('nomeParte', nome)
      // BRASIL = sem filtro de tribunal: uma consulta só cobre todos os tribunais do diário.
      if (tribunal !== 'BRASIL') url.searchParams.set('siglaTribunal', tribunal)
      url.searchParams.set('itensPorPagina', '100')
      url.searchParams.set('pagina', String(pagina))
      const j = await lerJson(await requisitar(url, { cabecalhos: { 'user-agent': 'credores-api/1.0' }, signal }))
      if (!Array.isArray(j?.items)) throw new ErroFonte('resposta_invalida')
      let novos = 0
      for (const item of j.items) {
        if (!item || typeof item !== 'object') continue
        // Página repetida pelo servidor não conta como lida de novo.
        // Sem id, a chave junta o conteúdo, o número do processo e os destinatários.
        const idItem = ['string', 'number'].includes(typeof item.id) ? String(item.id) : `${identificador(item)}|${sha256(String(item.texto ?? '')).toString('hex').slice(0, 16)}|${String(item.numeroprocessocommascara ?? '').slice(0, 30)}|${JSON.stringify(item.destinatarios ?? '').slice(0, 300)}`
        if (idItem && vistos.has(idItem)) continue
        if (idItem) vistos.add(idItem)
        novos++
        const numero = texto(item.numeroprocessocommascara, 30)
        if (!numero) continue
        const destinatarios = Array.isArray(item.destinatarios) ? item.destinatarios : []
        const meu = destinatarios.find(d => alvos.has(chaveNome(d?.nome)))
        if (!meu) continue
        const anterior = processos.get(numero)
        const data = texto(item.data_disponibilizacao, 10)
        // Tribunal e polo vêm de publicação do tribunal de origem do número; a de tribunal superior (recurso,
        // em que o polo pode vir invertido) só vale enquanto não houver uma da origem.
        const sigla = typeof item.siglaTribunal === 'string' && /^[A-Z0-9-]{2,10}$/.test(item.siglaTribunal) && item.siglaTribunal !== 'BRASIL' ? item.siglaTribunal : null
        const origem = analisarNumeroCnj(numero).tribunal ?? null
        // Preferência: 2 = publicação do tribunal do número; 1 = de outro tribunal que não é superior (carta
        // precatória, declínio de competência); 0 = de tribunal superior ou sem sigla. O diário usa siglas
        // próprias (conferido em 20/12/2026: TRE-DF no diário, TRE-DFT no DataJud).
        const daOrigem = !sigla || SUPERIORES.has(sigla) ? 0 : origem && (SIGLA_DO_DIARIO[sigla] ?? sigla) === origem ? 2 : 1
        if (anterior && (anterior.daOrigem > daOrigem || (anterior.daOrigem === daOrigem && (anterior.ultimaPublicacao || '') >= (data || '')))) continue
        processos.set(numero, {
          numeroCnj: numero,
          tribunal: tribunal !== 'BRASIL' ? tribunal : origem ?? sigla ?? 'Não informado',
          daOrigem,
          polo: poloDe(meu.polo),
          ...(texto(item.nomeClasse) ? { classe: texto(item.nomeClasse) } : {}),
          ...(texto(item.nomeOrgao) ? { orgao: texto(item.nomeOrgao) } : {}),
          parteNome: texto(meu.nome),
          identificadoPor: 'nome',
          ...(data ? { ultimaPublicacao: data } : {}),
        })
      }
      // Fim da lista: página vazia ou, quando a API informa o total, total alcançado
      // (o total é limitado a 10.000 pela API: nesse teto a lista nunca conta como completa).
      const total = Number.isInteger(j.count) ? j.count : null
      lidos += novos
      // Página sem nada novo (vazia ou repetida) encerra; só é "completo" se o total informado foi alcançado.
      if (!novos) { completo = total === null ? !j.items.length : lidos >= total && total < 10000; break }
      if (total !== null ? lidos >= total && total < 10000 : j.items.length < 100) { completo = true; break }
      pagina++
    }
    // daOrigem segue junto: quem junta duas grafias aplica a mesma preferência antes de descartá-lo.
    return { completo, processos: [...processos.values()] }
  }

  // Publicações de UM processo, pelo número: partes (quem processa quem) e o
  // texto das intimações mais recentes (despachos, decisões, sentenças). Pelo
  // número a consulta vale também para a Justiça do Trabalho (Res. CNJ
  // 121/2010, art. 4º, § 1º, II: número, advogado ou OAB). Só existe o que foi
  // publicado no diário; petições e documentos não aparecem aqui.
  // Identificador estável da comunicação: o do próprio DJEN; sem ele, o texto bruto.
  // Não depende de como o texto é limpo, cortado ou ocultado aqui.
  const escalar = v => (['string', 'number'].includes(typeof v) && v !== '' ? v : undefined)
  const identificador = i => String(escalar(i.id) ?? escalar(i.hash) ?? `${i.data_disponibilizacao}|${i.tipoDocumento}|${String(i.texto ?? '').length}|${String(i.texto ?? '').slice(0, 200)}`)
  const chaveEstavel = i => `p2|${sha256(identificador(i)).toString('hex').slice(0, 24)}`

  async function publicacoesDoProcesso(digitos, { signal, maximo = 5, maxCaracteres = 6000, cpf, nomes = [] } = {}) {
    if (!/^\d{20}$/.test(digitos)) throw new ErroFonte('numero_invalido')
    // Processo longo passa de 100 publicações: lê até maxPaginas páginas (as
    // mais recentes vêm primeiro); `completo` diz se leu todas.
    const brutos = [], vistos = new Set()
    let completo = false
    for (let pagina = 1; pagina <= maxPaginas; pagina++) {
      const url = new URL('/api/v1/comunicacao', base)
      url.searchParams.set('numeroProcesso', digitos)
      url.searchParams.set('itensPorPagina', '100')
      if (pagina > 1) url.searchParams.set('pagina', String(pagina))
      const j = await lerJson(await requisitar(url, { cabecalhos: { 'user-agent': 'credores-api/1.0' }, signal }))
      if (!Array.isArray(j?.items)) throw new ErroFonte('resposta_invalida')
      // Página repetida (servidor que ignora a paginação) não conta duas vezes.
      let novos = 0
      for (const i of j.items) {
        const chave = i && typeof i === 'object' ? identificador(i) : null
        if (chave === null || vistos.has(chave)) continue
        vistos.add(chave); brutos.push(i); novos++
      }
      const total = Number.isInteger(j.count) ? j.count : null
      // Leu tudo: página vazia ou só repetida, ou já tem o total informado (o total trava em 10.000).
      if (!novos || (total !== null && total < 10000 && brutos.length >= total)) { completo = true; break }
      if (total === null && j.items.length < 100) { completo = true; break }
    }
    // A busca pode trazer parecidos: ficam só as do número exato e não canceladas.
    const itens = brutos.filter(i => i && typeof i === 'object' && String(i.numero_processo ?? '').replace(/\D/g, '') === digitos && i.ativo !== false)
      .sort((a, b) => String(b.data_disponibilizacao || '').localeCompare(String(a.data_disponibilizacao || '')))
    const partes = new Map()
    for (const i of itens) {
      for (const d of Array.isArray(i.destinatarios) ? i.destinatarios : []) {
        const nome = texto(d?.nome, 200)
        if (nome && !partes.has(chaveNome(nome) + d.polo)) partes.set(chaveNome(nome) + d.polo, { nome, polo: poloDe(d.polo) })
      }
    }
    // Advogados intimados (o DJEN não diz de qual parte): servem para ligar processos da mesma pessoa.
    const advogados = new Map()
    for (const i of itens) {
      for (const a of Array.isArray(i.destinatarioadvogados) ? i.destinatarioadvogados : []) {
        // Chave: UF + número sem zeros à esquerda. Sem UF ou sem número (defensoria, cadastro incompleto) não serve para comparar.
        const uf = String(a?.advogado?.uf_oab ?? '').toUpperCase(), numero = String(a?.advogado?.numero_oab ?? '').replace(/\D/g, '').replace(/^0+/, '')
        const nome = texto(a?.advogado?.nome, 200)
        if (/^[A-Z]{2}$/.test(uf) && numero && nome && !advogados.has(uf + numero)) advogados.set(uf + numero, { nome, oab: uf + numero })
      }
    }
    const textos = itens.map(i => limparTexto(i.texto)) // uma vez por publicação
    // Desfecho procurado em TODAS as publicações lidas (a sentença pode ser mais antiga que as guardadas);
    // fica só o resultado e o trecho, com CPF de terceiro ocultado.
    const desfecho = desfechoDe(itens.map((i, n) => ({ data: texto(i.data_disponibilizacao, 10) ?? null, documento: texto(i.tipoDocumento, 60) ?? null, tipo: texto(i.tipoComunicacao, 60) ?? null, texto: cpf ? ocultarCpfsDeTerceiros(textos[n], cpf) : textos[n] })))
    return {
      total: itens.length,
      ...(completo ? {} : { totalParcial: true }),
      // Chaves de todas as publicações lidas (para o monitoramento saber o que é novo, mesmo sem guardar o texto).
      chaves: itens.map(chaveEstavel),
      // Conferência de identidade em TODAS as publicações, não só nas guardadas; do texto fica só o resultado.
      ...(cpf ? sinaisNoTexto(textos, cpf, nomes) : {}),
      ...(desfecho ? { desfecho } : {}),
      advogados: [...advogados.values()].slice(0, 15),
      partes: [...partes.values()].slice(0, 30),
      publicacoes: itens.slice(0, maximo).map((i, n) => {
        // No texto guardado, CPF de terceiro é ocultado.
        const t = cpf ? ocultarCpfsDeTerceiros(textos[n], cpf) : textos[n]
        return {
          chave: chaveEstavel(i),
          data: texto(i.data_disponibilizacao, 10) ?? null,
          tipo: texto(i.tipoComunicacao, 60) ?? null,
          documento: texto(i.tipoDocumento, 60) ?? null,
          orgao: texto(i.nomeOrgao, 200) ?? null,
          texto: t.slice(0, maxCaracteres),
          ...(t.length > maxCaracteres ? { cortado: true } : {}),
        }
      }),
    }
  }

  return { nome: 'djen', buscarPorNome, publicacoesDoProcesso }
}

module.exports = { criarDjen, exigirTribunaisPermitidos, limparTexto }
