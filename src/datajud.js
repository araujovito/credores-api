'use strict'
// DataJud — API pública do CNJ (https://datajud-wiki.cnj.jus.br/api-publica/).
//
// Consulta um processo pelo número CNJ: classe, assuntos, órgão julgador e
// andamentos. Gratuita e oficial, mas NÃO traz as partes (nome, CPF): serve
// para acompanhar processos já conhecidos, não para descobrir os de um CPF.
//
//   DATAJUD=ativado                    (padrão: desativado)
//   DATAJUD_CHAVE=APIKey ...           (padrão: a chave pública vigente na wiki)
//   DATAJUD_URL=https://api-publica.datajud.cnj.jus.br   (padrão)
//   TEMPO_LIMITE_MS_DATAJUD=90000      (padrão; respostas levam 15 a 50 s)
//
// O DataJud limita consultas seguidas (HTTP 429) de forma intermitente: não há
// nova tentativa automática, porque repetir logo depois piora o limite e não
// caberia no tempo limite. A API devolve 503 datajud_ocupado.
//
// A chave é pública e o CNJ pode trocá-la a qualquer momento. Se as consultas
// passarem a falhar com credencial_recusada, copie a nova em
// https://datajud-wiki.cnj.jus.br/api-publica/acesso e defina DATAJUD_CHAVE.
const { exigirUrlSegura, requisitar, lerJson } = require('./fornecedores/http')
const { ErroFonte } = require('./fornecedores/contrato')

const CHAVE_PUBLICA = 'APIKey TXpyMllLSUJIOW84aDU4bldtY2M6ZnQxaTN0WkxRcENaanQzWU9aRGw2dw=='
const MAX_MOVIMENTOS = 500

// Códigos de UF da numeração única (Resolução CNJ 65/2008): ordem alfabética
// do nome do estado. O 07 é o Distrito Federal.
const UFS = [null, 'ac', 'al', 'ap', 'am', 'ba', 'ce', 'df', 'es', 'go', 'ma', 'mt', 'ms', 'mg', 'pa', 'pb', 'pr', 'pe', 'pi', 'rj', 'rn', 'rs', 'ro', 'rr', 'sc', 'se', 'sp', 'to']

// Segmento (J) e tribunal (TR) do número → índice do DataJud. null = sem índice.
function indiceTribunal(j, tr) {
  const n = Number(tr)
  switch (j) {
    case '3': return n === 0 ? 'stj' : null
    case '4': return n >= 1 && n <= 6 ? `trf${n}` : null
    case '5': return n === 0 ? 'tst' : n >= 1 && n <= 24 ? `trt${n}` : null
    case '6': return n === 0 ? 'tse' : UFS[n] ? (n === 7 ? 'tre-dft' : `tre-${UFS[n]}`) : null
    case '7': return n === 0 ? 'stm' : null
    case '8': return UFS[n] ? (n === 7 ? 'tjdft' : `tj${UFS[n]}`) : null
    case '9': return { 13: 'tjmmg', 21: 'tjmrs', 26: 'tjmsp' }[n] ?? null
    default: return null // 1 = STF e 2 = CNJ não estão no DataJud
  }
}

// Aceita o número com ou sem pontuação. Confere o dígito verificador (módulo 97)
// antes de gastar uma chamada lenta com número digitado errado.
// Formato e dígito verificador, sem exigir que o tribunal esteja no DataJud
// (serve para número de STF, CNJ etc. declarado pelo titular).
function numeroCnjValido(entrada) {
  const d = typeof entrada === 'string' ? entrada.replace(/[\s.-]/g, '') : ''
  if (!/^\d{20}$/.test(d)) return null
  if (98n - (BigInt(d.slice(0, 7) + d.slice(9) + '00') % 97n) !== BigInt(d.slice(7, 9))) return null
  return { digitos: d, formatado: `${d.slice(0, 7)}-${d.slice(7, 9)}.${d.slice(9, 13)}.${d[13]}.${d.slice(14, 16)}.${d.slice(16)}` }
}

function analisarNumeroCnj(entrada) {
  const digitos = typeof entrada === 'string' ? entrada.replace(/[\s.-]/g, '') : ''
  if (!/^\d{20}$/.test(digitos)) return { erro: 'O número CNJ tem 20 dígitos (NNNNNNN-DD.AAAA.J.TR.OOOO).' }
  const [n, dv, ano, j, tr, origem] = [digitos.slice(0, 7), digitos.slice(7, 9), digitos.slice(9, 13), digitos[13], digitos.slice(14, 16), digitos.slice(16)]
  const esperado = 98n - (BigInt(n + ano + j + tr + origem + '00') % 97n)
  if (esperado !== BigInt(dv)) return { erro: 'Dígito verificador não confere: confira o número do processo.' }
  const indice = indiceTribunal(j, tr)
  if (!indice) return { erro: 'O DataJud não cobre o tribunal deste número (STF e CNJ ficam de fora).' }
  return { digitos, formatado: `${n}-${dv}.${ano}.${j}.${tr}.${origem}`, indice, tribunal: indice.toUpperCase() }
}

const texto = (v, max = 300) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null)
const inteiro = v => (Number.isSafeInteger(v) ? v : Number.isSafeInteger(Number(v)) && v !== '' && v !== null ? Number(v) : null)

// dataAjuizamento vem como "20250620021843" ou em ISO, conforme o tribunal.
// Sem fuso informado no formato compacto: devolvemos só a data.
function dataAjuizamento(v) {
  if (typeof v !== 'string') return null
  const compacto = v.match(/^(\d{4})(\d{2})(\d{2})\d{0,6}$/)
  const d = compacto ? `${compacto[1]}-${compacto[2]}-${compacto[3]}` : v.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) ? d : null
}

const dataHora = v => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null)
const nomeCodigo = o => (o && typeof o === 'object' ? { codigo: inteiro(o.codigo), nome: texto(o.nome) } : null)

function converterMovimento(m) {
  const complementos = (Array.isArray(m?.complementosTabelados) ? m.complementosTabelados : [])
    .map(c => texto(c?.nome) || texto(c?.descricao)).filter(Boolean)
  return {
    data: dataHora(m?.dataHora),
    codigo: inteiro(m?.codigo),
    nome: texto(m?.nome),
    ...(complementos.length ? { complementos } : {}),
  }
}

// Um processo pode ter um registro por grau (G1, G2, JE...): devolvemos todos.
function converterRegistro(s) {
  const sistema = nomeCodigo(s.sistema)
  const movimentos = (Array.isArray(s.movimentos) ? s.movimentos : []).map(converterMovimento)
    .sort((a, b) => (b.data || '').localeCompare(a.data || ''))
  return {
    grau: texto(s.grau, 10),
    classe: nomeCodigo(s.classe),
    assuntos: (Array.isArray(s.assuntos) ? s.assuntos : []).flat().map(nomeCodigo).filter(a => a && a.nome),
    orgaoJulgador: s.orgaoJulgador ? { ...nomeCodigo(s.orgaoJulgador), municipioIbge: inteiro(s.orgaoJulgador.codigoMunicipioIBGE) } : null,
    // O DataJud marca como "Inválido" quando o tribunal não informou o sistema.
    sistema: sistema && sistema.nome && sistema.nome !== 'Inválido' ? sistema.nome : null,
    formato: texto(s.formato?.nome, 50),
    dataAjuizamento: dataAjuizamento(s.dataAjuizamento),
    nivelSigilo: inteiro(s.nivelSigilo),
    atualizadoEm: dataHora(s.dataHoraUltimaAtualizacao),
    totalMovimentos: movimentos.length,
    movimentos: movimentos.slice(0, MAX_MOVIMENTOS),
  }
}

// Situação estimada pelos andamentos (tabela de movimentos do CNJ):
// 22 = Baixa Definitiva, 246 = Arquivamento Definitivo; 893 = Desarquivamento,
// 849 = Reativação. Vale o mais recente desses no grau de origem (G1 ou
// juizado): no 2º grau, "baixa" é só a devolução do processo à origem.
// É uma estimativa para orientar a leitura, não certidão.
const ENCERRA = new Set([22, 246]), REABRE = new Set([893, 849])
function situacaoEstimada(registros) {
  if (!registros.length) return 'nao_encontrado'
  const origem = registros.filter(r => ['G1', 'JE'].includes(r.grau))
  if (!origem.length) return 'indefinida'
  // Sem nenhum andamento codificado não há como estimar.
  if (!origem.some(r => r.movimentos.some(m => Number.isInteger(m.codigo)))) return 'indefinida'
  const encerrado = r => {
    const marcos = r.movimentos.filter(m => ENCERRA.has(m.codigo) || REABRE.has(m.codigo)) // já vêm do mais novo para o mais antigo
    if (!marcos.length) return false
    // Baixa e reabertura lançadas no mesmo instante: prevalece a reabertura.
    const noTopo = marcos.filter(m => m.data === marcos[0].data)
    return !noTopo.some(m => REABRE.has(m.codigo))
  }
  return origem.every(encerrado) ? 'encerrado' : 'ativo'
}

// Resumo de um processo para a análise: situação, datas e último andamento.
function resumirProcesso(resultado) {
  const registros = resultado.registros
  const ultimo = registros.flatMap(r => r.movimentos.slice(0, 1).map(m => ({ ...m, grau: r.grau })))
    .sort((a, b) => (b.data || '').localeCompare(a.data || ''))[0]
  const principal = registros.find(r => ['G1', 'JE'].includes(r.grau)) || registros[0]
  return {
    situacao: situacaoEstimada(registros),
    ...(principal ? {
      classe: principal.classe?.nome ?? null,
      assuntos: [...new Set(registros.flatMap(r => (r.assuntos || []).map(a => a.nome)))].slice(0, 10),
      orgaoJulgador: principal.orgaoJulgador?.nome ?? null,
      sistema: principal.sistema,
      ajuizadoEm: registros.map(r => r.dataAjuizamento).filter(Boolean).sort()[0] ?? null,
      graus: registros.map(r => r.grau).filter(Boolean),
      totalMovimentos: registros.reduce((a, r) => a + r.totalMovimentos, 0),
    } : {}),
    ...(ultimo ? { ultimoMovimento: { data: ultimo.data, nome: ultimo.nome, grau: ultimo.grau } } : {}),
  }
}

function criarDatajud(env = {}) {
  if ((env.DATAJUD || 'desativado') !== 'ativado') return null
  const base = exigirUrlSegura(env.DATAJUD_URL || 'https://api-publica.datajud.cnj.jus.br', 'DATAJUD_URL')
  const chave = env.DATAJUD_CHAVE || CHAVE_PUBLICA
  if (!/^APIKey \S+$/.test(chave)) throw new Error('DATAJUD_CHAVE deve ter o formato "APIKey <chave>"')

  return {
    nome: 'datajud',
    // numero: resultado de analisarNumeroCnj (já validado).
    async consultar(numero, { signal } = {}) {
      const url = new URL(`/api_publica_${numero.indice}/_search`, base)
      const r = await requisitar(url, {
        metodo: 'POST',
        cabecalhos: { authorization: chave, 'user-agent': 'credores-api/1.0' },
        corpo: { size: 10, query: { match: { numeroProcesso: numero.digitos } } },
        signal,
      })
      const j = await lerJson(r)
      const hits = j?.hits?.hits
      if (!Array.isArray(hits)) throw new ErroFonte('resposta_invalida')
      // match pode trazer parecidos: ficam só os do número exato.
      const registros = hits.map(h => h?._source).filter(s => s && String(s.numeroProcesso) === numero.digitos).map(converterRegistro)
      return { numeroCnj: numero.formatado, tribunal: numero.tribunal, encontrado: registros.length > 0, registros }
    },
  }
}

module.exports = { criarDatajud, analisarNumeroCnj, numeroCnjValido, indiceTribunal, situacaoEstimada, resumirProcesso, CHAVE_PUBLICA }
