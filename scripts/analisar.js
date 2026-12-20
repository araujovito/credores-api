'use strict'
// Fluxo completo pelo terminal, contra o serviço em execução:
//   registra o termo -> executa a análise -> espera os andamentos -> salva o relatório.
//
//   CREDORES_CHAVE_API=<chave> npm run analisar
//
// Pergunta os dados na hora (nada de CPF em argumento, para não ficar no
// histórico do terminal). O relatório é salvo EM CLARO, fora do banco cifrado e
// do expurgo: fica em dados/relatorios/ (fora do git) com permissão só do dono;
// apague depois de usar. As consultas pagas são cobradas normalmente.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const readline = require('node:readline/promises')

const TIPOS = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }
const FONTES = ['cadastro', 'criminal', 'financeiro', 'judicial', 'dividas']
const hoje = (dias = 0) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(Date.now() + dias * 86_400_000)

async function principal({ env = process.env, entrada = process.stdin, saida = process.stdout, pasta } = {}) {
  const base = (env.CREDORES_URL || 'http://127.0.0.1:8080').replace(/\/$/, '')
  // Fila de linhas: funciona digitando e também com a entrada redirecionada
  // (respostas que chegam antes da pergunta não se perdem).
  const rl = readline.createInterface({ input: entrada })
  const linhas = [], esperando = []
  let fim = false
  rl.on('line', l => (esperando.length ? esperando.shift()(l) : linhas.push(l)))
  rl.on('close', () => { fim = true; for (const e of esperando.splice(0)) e('') })
  const perguntar = async (texto, padrao = '') => {
    saida.write(padrao ? `${texto} [${padrao}]: ` : `${texto}: `)
    const resposta = linhas.length ? linhas.shift() : fim ? '' : await new Promise(ok => esperando.push(ok))
    return resposta.trim() || padrao
  }
  const dizer = t => saida.write(t + '\n')
  try {
    const chave = env.CREDORES_CHAVE_API || await perguntar('Chave de API')
    const operador = env.CREDORES_OPERADOR || await perguntar('Seu identificador de operador (ex.: ana)')
    const chamar = async (metodo, caminho, corpo, limiteMs = 30_000) => {
      const r = await fetch(base + caminho, {
        method: metodo, signal: AbortSignal.timeout(limiteMs),
        headers: { authorization: `Bearer ${chave}`, 'x-operador': operador, ...(corpo ? { 'content-type': 'application/json' } : {}) },
        body: corpo ? JSON.stringify(corpo) : undefined,
      })
      const texto = await r.text()
      if (!r.ok) {
        let erro; try { erro = JSON.parse(texto).erro } catch { /* resposta não é JSON */ }
        throw new Error(`${metodo} ${caminho} -> ${r.status} ${erro?.codigo ?? ''} ${erro?.mensagem ?? ''}`.trim())
      }
      return r.headers.get('content-type')?.includes('json') ? JSON.parse(texto) : texto
    }

    const arquivoTermo = await perguntar('Arquivo do termo assinado (PDF, PNG ou JPG)')
    const tipo = TIPOS[path.extname(arquivoTermo).toLowerCase()]
    if (!tipo || !fs.existsSync(arquivoTermo)) throw new Error('Termo não encontrado ou em formato não aceito.')
    const nome = await perguntar('Nome completo do titular')
    const cpf = await perguntar('CPF')
    const nascimento = await perguntar('Nascimento (AAAA-MM-DD; Enter para pular)')
    const nomeMae = await perguntar('Nome da mãe (Enter para pular)')
    const ufNascimento = await perguntar('UF de nascimento (Enter para pular)')
    const finalidade = await perguntar('Finalidade, como no termo')
    const fontes = (await perguntar('Fontes autorizadas', FONTES.join(','))).split(',').map(f => f.trim()).filter(Boolean)
    const declarados = (await perguntar('Processos declarados pelo titular, separados por vírgula (Enter se nenhum)')).split(',').map(n => n.trim()).filter(Boolean)
    const validaAte = await perguntar('Autorização válida até (AAAA-MM-DD)', hoje(90))

    const autorizacao = await chamar('POST', '/v1/autorizacoes', {
      cpf, nome, finalidade, escopos: fontes, concedidaEm: hoje(), validaAte,
      ...(nascimento ? { nascimento } : {}), ...(nomeMae ? { nomeMae } : {}), ...(ufNascimento ? { ufNascimento } : {}),
      ...(declarados.length ? { processosDeclarados: declarados } : {}),
      termo: { tipo, base64: fs.readFileSync(arquivoTermo).toString('base64') },
    })
    dizer(`Autorização registrada: ${autorizacao.id}`)
    dizer('Executando a análise (pode levar alguns minutos)...')
    let analise = await chamar('POST', '/v1/analises', { idOperacao: crypto.randomUUID(), autorizacaoId: autorizacao.id, fontes }, 600_000)
    dizer(`Análise ${analise.id}: ${Object.entries(analise.fontes ?? {}).map(([f, r]) => `${f}=${r.situacao}${r.erro ? `(${r.erro})` : ''}`).join(' ')}`)

    // Os andamentos chegam em segundo plano (DataJud: até 1 min por processo).
    const espera = Number(env.CREDORES_ESPERA_MS || 5000)
    for (let i = 0; analise.andamentos?.situacao === 'pendente' && i < 180; i++) {
      await new Promise(r => setTimeout(r, espera))
      analise = await chamar('GET', `/v1/analises/${analise.id}`)
    }
    const j = analise.resumo?.judicial
    if (j) dizer(`Processos: ${j.quantidade} (réu ${j.reu.length}, autor ${j.autor.length}, outros ${j.outros.length})${analise.andamentos ? `; andamentos ${analise.andamentos.situacao}` : ''}`)
    for (const a of analise.alertas ?? []) dizer(`  ! ${a.mensagem}`)

    const destino = pasta || path.join(__dirname, '..', 'dados', 'relatorios')
    fs.mkdirSync(destino, { recursive: true, mode: 0o700 })
    const arquivo = path.join(destino, `analise-${analise.id}.html`)
    fs.writeFileSync(arquivo, await chamar('GET', `/v1/analises/${analise.id}/relatorio`), { mode: 0o600 })
    dizer(`Relatório salvo em ${arquivo} (em claro: apague depois de usar).`)
    dizer('A revisão e as decisões de identidade são de outro operador: POST /v1/analises/<id>/revisao e /identidade.')
    return { analiseId: analise.id, arquivo }
  } finally { rl.close() }
}

if (require.main === module) principal().catch(e => { console.error(`Falhou: ${e.message}`); process.exitCode = 1 })
module.exports = { principal }
