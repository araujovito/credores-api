'use strict'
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
const { sinaisNoTexto } = require('./identidade')
const { exigirUrlSegura, requisitar, lerJson } = require('./fornecedores/http')
const { ErroFonte } = require('./fornecedores/contrato')
const { chaveNome } = require('./cpf')

const POLOS = { A: 'Autor', P: 'Réu' }
const texto = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

function exigirTribunaisPermitidos(lista) {
  for (const t of lista) if (!/^[A-Z0-9-]{2,10}$/.test(t)) throw new Error(`Tribunal inválido para o DJEN: ${t}`)
  return lista
}

function criarDjen(env = {}) {
  const base = exigirUrlSegura(env.DJEN_URL || 'https://comunicaapi.pje.jus.br', 'DJEN_URL')
  const maxPaginas = Number(env.DJEN_MAX_PAGINAS || 3)
  if (!Number.isInteger(maxPaginas) || maxPaginas < 1 || maxPaginas > 10) throw new Error('DJEN_MAX_PAGINAS deve ser inteiro entre 1 e 10')

  // Devolve { completo, processos } só com as publicações em que um
  // destinatário tem o nome procurado (acentos, caixa e partículas ignorados).
  // A busca do DJEN é aproximada: os demais nomes são descartados em memória.
  // aceitos: outras grafias do mesmo titular (ex.: nome do termo e da Receita).
  async function buscarPorNome(nome, tribunal, { signal, aceitos = [] } = {}) {
    exigirTribunaisPermitidos([tribunal])
    if (chaveNome(nome).split(' ').length < 2) throw new ErroFonte('nome_insuficiente')
    const alvos = new Set([nome, ...aceitos].map(chaveNome).filter(c => c.split(' ').length >= 2))
    const processos = new Map()
    let pagina = 1, completo = false, lidos = 0
    while (pagina <= maxPaginas) {
      const url = new URL('/api/v1/comunicacao', base)
      url.searchParams.set('nomeParte', nome)
      url.searchParams.set('siglaTribunal', tribunal)
      url.searchParams.set('itensPorPagina', '100')
      url.searchParams.set('pagina', String(pagina))
      const j = await lerJson(await requisitar(url, { cabecalhos: { 'user-agent': 'credores-api/1.0' }, signal }))
      if (!Array.isArray(j?.items)) throw new ErroFonte('resposta_invalida')
      for (const item of j.items) {
        if (!item || typeof item !== 'object') continue
        const numero = texto(item.numeroprocessocommascara, 30)
        if (!numero) continue
        const destinatarios = Array.isArray(item.destinatarios) ? item.destinatarios : []
        const meu = destinatarios.find(d => alvos.has(chaveNome(d?.nome)))
        if (!meu) continue
        const anterior = processos.get(numero)
        const data = texto(item.data_disponibilizacao, 10)
        if (anterior && (anterior.ultimaPublicacao || '') >= (data || '')) continue
        processos.set(numero, {
          numeroCnj: numero,
          tribunal,
          polo: POLOS[meu.polo] || 'Não identificado',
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
      lidos += j.items.length
      if (!j.items.length || (total !== null ? lidos >= total && total < 10000 : j.items.length < 100)) { completo = true; break }
      pagina++
    }
    return { completo, processos: [...processos.values()] }
  }

  // Publicações de UM processo, pelo número: partes (quem processa quem) e o
  // texto das intimações mais recentes (despachos, decisões, sentenças). Pelo
  // número a consulta vale também para a Justiça do Trabalho (Res. CNJ
  // 121/2010, art. 4º, § 1º, II: número, advogado ou OAB). Só existe o que foi
  // publicado no diário; petições e documentos não aparecem aqui.
  async function publicacoesDoProcesso(digitos, { signal, maximo = 5, maxCaracteres = 6000, cpf, nomes = [] } = {}) {
    if (!/^\d{20}$/.test(digitos)) throw new ErroFonte('numero_invalido')
    // Processo longo passa de 100 publicações: lê até maxPaginas páginas (as
    // mais recentes vêm primeiro); `completo` diz se leu todas.
    const brutos = []
    let completo = false
    for (let pagina = 1; pagina <= maxPaginas; pagina++) {
      const url = new URL('/api/v1/comunicacao', base)
      url.searchParams.set('numeroProcesso', digitos)
      url.searchParams.set('itensPorPagina', '100')
      if (pagina > 1) url.searchParams.set('pagina', String(pagina))
      const j = await lerJson(await requisitar(url, { cabecalhos: { 'user-agent': 'credores-api/1.0' }, signal }))
      if (!Array.isArray(j?.items)) throw new ErroFonte('resposta_invalida')
      brutos.push(...j.items)
      if (j.items.length < 100) { completo = true; break }
    }
    // A busca pode trazer parecidos: ficam só as do número exato e não canceladas.
    const itens = brutos.filter(i => i && typeof i === 'object' && String(i.numero_processo ?? '').replace(/\D/g, '') === digitos && i.ativo !== false)
      .sort((a, b) => String(b.data_disponibilizacao || '').localeCompare(String(a.data_disponibilizacao || '')))
    const partes = new Map()
    for (const i of itens) {
      for (const d of Array.isArray(i.destinatarios) ? i.destinatarios : []) {
        const nome = texto(d?.nome, 200)
        if (nome && !partes.has(chaveNome(nome) + d.polo)) partes.set(chaveNome(nome) + d.polo, { nome, polo: POLOS[d.polo] || 'Não identificado' })
      }
    }
    const limpar = t => String(t ?? '').replace(/<(br|\/p|\/div|\/tr|\/li)\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
      .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()
    // Advogados intimados (o DJEN não diz de qual parte): servem para ligar processos da mesma pessoa.
    const advogados = new Map()
    for (const i of itens) {
      for (const a of Array.isArray(i.destinatarioadvogados) ? i.destinatarioadvogados : []) {
        const oab = `${texto(a?.advogado?.uf_oab, 2) ?? ''}${String(a?.advogado?.numero_oab ?? '').replace(/\W/g, '')}`.toUpperCase()
        const nome = texto(a?.advogado?.nome, 200)
        if (oab.length > 2 && nome && !advogados.has(oab)) advogados.set(oab, { nome, oab })
      }
    }
    return {
      total: itens.length,
      ...(completo ? {} : { totalParcial: true }),
      // Conferência de identidade em TODAS as publicações, não só nas guardadas; do texto fica só o resultado.
      ...(cpf ? sinaisNoTexto(itens.map(i => limpar(i.texto)), cpf, nomes) : {}),
      advogados: [...advogados.values()].slice(0, 15),
      partes: [...partes.values()].slice(0, 30),
      publicacoes: itens.slice(0, maximo).map(i => {
        const t = limpar(i.texto)
        return {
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

module.exports = { criarDjen, exigirTribunaisPermitidos }
