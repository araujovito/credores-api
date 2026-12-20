'use strict'
// Base comum das APIs da Infosimples (https://api.infosimples.com/api/v2/consultas/<serviço>).
// A resposta HTTP é sempre 200; o resultado vem em "code" no corpo:
// 200 sucesso; 600–622 falhas (algumas cobradas, ver header.billable).
const { exigirUrlSegura, requisitar, lerJson, baixarDeUrlExterna } = require('./http')
const { ErroFonte } = require('./contrato')

const ERROS = {
  601: 'credencial_recusada', 603: 'credencial_recusada',
  604: 'erro_de_integracao', // parâmetro de controle inválido (ex.: timeout < 15): problema nosso
  605: 'tempo_esgotado',
  606: 'dados_recusados_pela_fonte', 607: 'dados_recusados_pela_fonte', 608: 'dados_recusados_pela_fonte',
  611: 'dados_incompletos_na_fonte', 612: 'sem_resultado', 619: 'dados_alterados_na_fonte',
  620: 'fonte_recusou_consulta', 622: 'consulta_repetida',
}

// "21/12/2023" ou "21/12/2023 15:20:32" -> "2023-12-21"
const isoDeBr = v => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(v || ''))
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined
}

// "R$ 1.234,56", "1.234,56", "1234.56" ou número -> centavos; null se não der para ler.
function centavosDe(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v * 100)
  const s = String(v ?? '').replace(/[R$\s]/g, '')
  if (!s) return null
  const normal = s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s
  return /^\d+(\.\d+)?$/.test(normal) ? Math.round(Number(normal) * 100) : null
}

function criarCliente(env) {
  const base = exigirUrlSegura(env.INFOSIMPLES_BASE_URL || 'https://api.infosimples.com/api/v2/consultas/', 'INFOSIMPLES_BASE_URL')
  const token = env.INFOSIMPLES_TOKEN
  if (!token) throw new Error('Defina INFOSIMPLES_TOKEN')
  const limiteDocumento = Number(env.LIMITE_DOCUMENTO_BYTES || 5 * 1024 * 1024)

  // Devolve { code, data, j, custoCentavos }. Lança ErroFonte nos códigos de falha,
  // exceto os listados em "aceitar" (ex.: 612 quando "nada encontrado" é resposta válida).
  async function chamar(servico, parametros, { signal, limiteMs, aceitar = [] } = {}) {
    // A Infosimples exige timeout >= 15 s; pedimos que desista um pouco antes do nosso limite.
    const limite = Number.isFinite(limiteMs) && limiteMs > 0 ? Math.min(limiteMs, 600000) : 60000
    const form = new URLSearchParams({ token, timeout: String(Math.max(Math.floor(limite / 1000) - 5, 15)) })
    for (const [k, v] of Object.entries(parametros)) if (v !== undefined && v !== null && v !== '') form.set(k, String(v))
    const r = await requisitar(new URL(servico, base), {
      metodo: 'POST',
      cabecalhos: { 'content-type': 'application/x-www-form-urlencoded' },
      corpoBruto: form.toString(),
      signal,
    })
    const j = await lerJson(r)
    const preco = Number.parseFloat(j?.header?.price)
    const custoCentavos = Number.isFinite(preco) ? Math.round(preco * 100) : (j?.header?.billable ? null : 0)
    if (j?.code === 200 || aceitar.includes(j?.code)) return { code: j.code, data: Array.isArray(j.data) ? j.data : [], j, custoCentavos }
    const erro = new ErroFonte((Object.hasOwn(ERROS, j?.code) && ERROS[j.code]) || (Number.isInteger(j?.code) ? 'fonte_indisponivel' : 'resposta_invalida'))
    if (j?.header?.billable === true) erro.custoCentavos = custoCentavos ?? null
    // Texto da fonte só para diagnóstico em tela; o serviço grava apenas o código.
    erro.detalhe = `${j?.code}: ${Array.isArray(j?.errors) ? j.errors.join('; ') : ''}`.slice(0, 300)
    erro.codigoFonte = j?.code
    throw erro
  }

  // Comprovante (PDF ou HTML). Falha aqui não descarta o resultado já cobrado.
  async function comprovante(j, nomeBase, signal) {
    const url = (Array.isArray(j?.data) && j.data[0]?.site_receipt) || (Array.isArray(j?.site_receipts) && j.site_receipts[0])
    if (typeof url !== 'string') return []
    try {
      // O link vem da resposta: nunca pode apontar para a própria máquina ou rede interna.
      const doc = await baixarDeUrlExterna(url, { signal, permitirLocal: ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) }, limiteDocumento)
      const tipo = doc.tipo === 'application/pdf' ? 'application/pdf' : doc.tipo === 'text/html' ? 'text/html' : null
      return tipo ? [{ tipo, nome: `${nomeBase}.${tipo === 'application/pdf' ? 'pdf' : 'html'}`, conteudo: doc.conteudo }] : []
    } catch { return [] }
  }

  return { chamar, comprovante }
}

const somaCustos = (...valores) => {
  const conhecidos = valores.filter(v => Number.isSafeInteger(v))
  return conhecidos.length ? conhecidos.reduce((a, b) => a + b, 0) : undefined
}

module.exports = { criarCliente, isoDeBr, centavosDe, somaCustos }
