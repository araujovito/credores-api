'use strict'
// Fluxo completo pelo terminal, contra o serviço em execução:
//   registra o termo -> executa a análise -> espera os andamentos -> salva o relatório.
//
//   read -rs CREDORES_CHAVE_API && export CREDORES_CHAVE_API    # lê a chave sem eco e sem deixá-la no histórico
//   npm run analisar
//
// Se a execução falhar depois de registrar a autorização (tempo esgotado, queda),
// o comando mostra como retomar: CREDORES_AUTORIZACAO_ID e CREDORES_ID_OPERACAO
// repetem a MESMA análise, sem registrar outro termo nem pagar de novo.
//
// Pergunta os dados na hora (nada de CPF em argumento, para não ficar no
// histórico do terminal). O relatório é salvo EM CLARO, fora do banco cifrado e
// fica em dados/relatorios/ (fora do git) com permissão só do dono. O serviço
// apaga o arquivo quando a análise é eliminada ou expira; antes disso, apague
// depois de usar. As consultas pagas são cobradas normalmente.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const readline = require('node:readline/promises')

const TIPOS = { '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }
const FONTES = ['cadastro', 'criminal', 'financeiro', 'judicial', 'dividas']
const hoje = (dias = 0) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' }).format(Date.now() + dias * 86_400_000)

// A mesma pasta que o serviço limpa quando a análise deixa de existir (src/config.js):
// RELATORIOS_DIR, ou "relatorios" ao lado do banco. Lê só essas duas chaves do .env.
function pastaDoServico(env) {
  const raiz = path.join(__dirname, '..')
  let doArquivo = {}
  try { doArquivo = require('node:util').parseEnv(fs.readFileSync(path.join(raiz, '.env'), 'utf8')) } catch { /* sem .env */ }
  const dir = env.RELATORIOS_DIR || doArquivo.RELATORIOS_DIR, banco = env.BANCO || doArquivo.BANCO
  if (dir) return path.resolve(raiz, dir)
  return path.join(path.dirname(path.resolve(raiz, banco && banco !== ':memory:' ? banco : 'dados/credores.db')), 'relatorios')
}

async function principal({ env = process.env, entrada = process.stdin, saida = process.stdout, pasta } = {}) {
  const base = (env.CREDORES_URL || 'http://127.0.0.1:8080').replace(/\/$/, '')
  // A chave, o CPF e o termo vão para este endereço: fora da própria máquina, só com HTTPS.
  const destinoApi = new URL(base)
  if (destinoApi.protocol !== 'https:' && !(destinoApi.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(destinoApi.hostname))) throw new Error('CREDORES_URL precisa usar HTTPS (HTTP só para 127.0.0.1 ou localhost).')
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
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
        // A mensagem vem do servidor: sem caracteres de controle no terminal.
        throw new Error(`${metodo} ${caminho} -> ${r.status} ${erro?.codigo ?? ''} ${erro?.mensagem ?? ''}`.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').trim())
      }
      return r.headers.get('content-type')?.includes('json') ? JSON.parse(texto) : texto
    }

    // Antes de perguntar tudo: o serviço responde e a chave vale?
    try { await chamar('GET', '/v1/fontes') } catch (e) { throw new Error(e.message.includes('->') ? e.message : `Serviço fora do ar em ${base} (${e.cause?.code ?? e.message}).`) }

    let autorizacao, fontes
    if (env.CREDORES_AUTORIZACAO_ID) {
      // Retomada: a autorização já foi registrada numa execução anterior.
      if (!UUID.test(env.CREDORES_AUTORIZACAO_ID)) throw new Error('CREDORES_AUTORIZACAO_ID não é um identificador válido.')
      // Sem o id da operação seria uma análise nova, com consultas pagas de novo: retomar exige os dois.
      if (!env.CREDORES_ID_OPERACAO) throw new Error('Para retomar, informe também CREDORES_ID_OPERACAO (o comando completo foi mostrado quando a análise parou).')
      autorizacao = await chamar('GET', `/v1/autorizacoes/${env.CREDORES_AUTORIZACAO_ID}`)
      fontes = autorizacao.escopos
      dizer(`Retomando com a autorização ${autorizacao.id}, de ${autorizacao.titular?.nome ?? '?'} (CPF ${autorizacao.titular?.cpfMascarado ?? '?'}; fontes: ${fontes.join(', ')}).`)
    } else {
      const arquivoTermo = await perguntar('Arquivo do termo assinado (PDF, PNG ou JPG)')
      const tipo = TIPOS[path.extname(arquivoTermo).toLowerCase()]
      const info = tipo ? fs.statSync(arquivoTermo, { throwIfNoEntry: false }) : null
      if (!info?.isFile()) throw new Error('Termo não encontrado ou em formato não aceito.')
      if (info.size > 5 * 1024 * 1024) throw new Error('Termo acima de 5 MB: reduza o arquivo.')
      const nome = await perguntar('Nome completo do titular')
      const cpf = await perguntar('CPF')
      const nascimento = await perguntar('Nascimento (AAAA-MM-DD; Enter para pular)')
      const nomeMae = await perguntar('Nome da mãe (Enter para pular)')
      const ufNascimento = await perguntar('UF de nascimento (Enter para pular)')
      const finalidade = await perguntar('Finalidade, como no termo')
      fontes = (await perguntar('Fontes autorizadas', FONTES.join(','))).split(',').map(f => f.trim()).filter(Boolean)
      const declarados = (await perguntar('Processos declarados pelo titular, separados por vírgula (Enter se nenhum)')).split(',').map(n => n.trim()).filter(Boolean)
      const validaAte = await perguntar('Autorização válida até (AAAA-MM-DD)', hoje(90))
      const concedidaEm = await perguntar('Data da assinatura do termo (AAAA-MM-DD)', hoje())

      autorizacao = await chamar('POST', '/v1/autorizacoes', {
        cpf, nome, finalidade, escopos: fontes, concedidaEm, validaAte,
        ...(nascimento ? { nascimento } : {}), ...(nomeMae ? { nomeMae } : {}), ...(ufNascimento ? { ufNascimento } : {}),
        ...(declarados.length ? { processosDeclarados: declarados } : {}),
        termo: { tipo, base64: fs.readFileSync(arquivoTermo).toString('base64') },
      })
      dizer(`Autorização registrada: ${autorizacao.id}`)
    }
    const idOperacao = env.CREDORES_ID_OPERACAO || crypto.randomUUID()
    const retomar = `CREDORES_AUTORIZACAO_ID=${autorizacao.id} CREDORES_ID_OPERACAO=${idOperacao} npm run analisar`
    dizer('Executando a análise (pode levar alguns minutos)...')
    let analise
    try { analise = await chamar('POST', '/v1/analises', { idOperacao, autorizacaoId: autorizacao.id, fontes }, 600_000) } catch (e) {
      // A análise pode ter concluído no servidor: repetir com os mesmos identificadores devolve a mesma, sem novo termo nem nova cobrança.
      throw new Error(`${e.message}\nPara retomar a mesma análise: ${retomar}`)
    }
    // O identificador vira nome de arquivo: só aceita o formato esperado.
    if (!UUID.test(String(analise?.id))) throw new Error('O serviço devolveu um identificador de análise inesperado.')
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

    const destino = pasta || pastaDoServico(env)
    // Serviço com banco em memória (teste) não tem pasta de relatórios e não limpa esta.
    if (!pasta && !(env.RELATORIOS_DIR) && env.BANCO === ':memory:') dizer('Aviso: com BANCO=:memory: o serviço não apaga este relatório; apague o arquivo à mão.')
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
