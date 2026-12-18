'use strict'
// Escavador — API v2, processos de um envolvido por CPF (fonte: judicial).
// Documentação: https://api.escavador.com/v2/docs/
//
//   FONTE_JUDICIAL=escavador
//   ESCAVADOR_URL=https://api.escavador.com     (padrão)
//   ESCAVADOR_TOKEN=...
//   ESCAVADOR_MAX_PAGINAS=10                    (padrão; cada página tem até 100 processos)
//
// Paginação por cursor em links.next. O custo de cada chamada vem no cabeçalho
// Creditos-Utilizados (em centavos) e vai para as métricas.
const { exigirUrlSegura, requisitar, lerJson } = require('./http')
const { ErroFonte } = require('./contrato')
const { normalizarNome } = require('../cpf')

const POLOS = { ATIVO: 'Autor', PASSIVO: 'Réu' }
const texto = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)

// Acha, entre os envolvidos de todas as fontes do processo, a participação do
// titular: primeiro pelo CPF, depois pelo nome (que então exige revisão).
function participacao(item, cpf, nomeTitular) {
  const envolvidos = (item.fontes || []).flatMap(f => (Array.isArray(f?.envolvidos) ? f.envolvidos : []))
  const porCpf = envolvidos.find(e => String(e?.cpf || '').replace(/\D/g, '') === cpf)
  if (porCpf) return { e: porCpf, identificadoPor: 'cpf' }
  const nome = normalizarNome(nomeTitular)
  const porNome = envolvidos.find(e => normalizarNome(e?.nome) === nome)
  return { e: porNome, identificadoPor: 'nome' }
}

function converter(item, cpf, nomeTitular) {
  const { e, identificadoPor } = participacao(item, cpf, nomeTitular)
  const fonte = (item.fontes || [])[0] || {}
  const classe = texto(fonte.capa?.classe) || texto(fonte.tipo_normalizado)
  const status = fonte.status_predito === 'ATIVO' ? 'Ativo (previsto pela fonte)' : fonte.status_predito === 'INATIVO' ? 'Inativo (previsto pela fonte)' : undefined
  return {
    numeroCnj: texto(item.numero_cnj, 50),
    polo: POLOS[e?.polo] || texto(e?.tipo_normalizado) || 'Não identificado',
    ...(classe ? { classe } : {}),
    ...(status ? { situacao: status } : {}),
    ...(texto(e?.nome) ? { parteNome: texto(e.nome) } : {}),
    identificadoPor,
  }
}

function criar({ env }) {
  const base = exigirUrlSegura(env.ESCAVADOR_URL || 'https://api.escavador.com', 'ESCAVADOR_URL')
  const token = env.ESCAVADOR_TOKEN
  if (!token) throw new Error('Defina ESCAVADOR_TOKEN')
  const maxPaginas = Number(env.ESCAVADOR_MAX_PAGINAS || 10)
  if (!Number.isInteger(maxPaginas) || maxPaginas < 1 || maxPaginas > 100) throw new Error('ESCAVADOR_MAX_PAGINAS deve ser inteiro entre 1 e 100')

  return {
    nome: 'escavador',
    async consultar({ cpf, nome, signal }) {
      let url = new URL('/api/v2/envolvido/processos', base)
      url.searchParams.set('cpf_cnpj', cpf)
      url.searchParams.set('limit', '100')

      const processos = []
      let custoCentavos = 0, paginas = 0
      while (url && paginas < maxPaginas) {
        // O token só vai para o mesmo servidor configurado.
        if (url.origin !== base.origin) throw new ErroFonte('resposta_invalida')
        const r = await requisitar(url, { cabecalhos: { authorization: `Bearer ${token}` }, aceitar: [404], signal })
        custoCentavos += Number(r.headers.get('creditos-utilizados')) || 0
        paginas++
        if (r.status === 404) { url = null; break } // envolvido não encontrado: nenhum processo
        const j = await lerJson(r)
        if (!Array.isArray(j?.items)) throw new ErroFonte('resposta_invalida')
        for (const item of j.items) {
          const p = converter(item, cpf, nome)
          if (p.numeroCnj) processos.push(p)
        }
        url = j.links?.next ? new URL(j.links.next) : null
      }
      return { dados: { completo: url === null, processos }, custoCentavos }
    },
  }
}

module.exports = { criar }
