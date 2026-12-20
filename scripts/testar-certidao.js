'use strict'
// Emite UMA certidão real pela Infosimples para conferir a integração.
// Use só com os dados de quem autorizou (ex.: os seus). Gasta cerca de R$ 0,24.
// Nada é gravado em disco. Para guardar o comprovante (em claro, fora do banco
// cifrado e do expurgo), rode com --salvar e apague o arquivo depois de conferir.
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline/promises')
const arquivoEnv = path.join(__dirname, '..', '.env')
if (fs.existsSync(arquivoEnv)) process.loadEnvFile(arquivoEnv)
const { normalizarCpf } = require('../src/cpf')
const { validarResposta } = require('../src/fornecedores/contrato')
const infosimples = require('../src/fornecedores/infosimples-pf')

;(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const ok = (await rl.question('Esta pessoa autorizou a consulta da própria certidão? (s/n) ')).trim().toLowerCase()
  if (ok !== 's') { console.log('Cancelado.'); return rl.close() }
  const nome = (await rl.question('Nome completo: ')).trim()
  const nascimento = (await rl.question('Data de nascimento (AAAA-MM-DD): ')).trim()
  const cpf = normalizarCpf(await rl.question('CPF: '))
  const nomeMae = (await rl.question('Nome da mãe, como no documento (Enter para pular): ')).trim() || undefined
  const ufNascimento = (await rl.question('UF de nascimento, ex.: RJ (Enter para pular): ')).trim().toUpperCase() || undefined
  rl.close()
  if (!cpf || !/^\d{4}-\d{2}-\d{2}$/.test(nascimento) || !nome) { console.log('Dados inválidos.'); process.exitCode = 1; return }

  const limite = Number(process.env.TEMPO_LIMITE_MS_CRIMINAL || 90000)
  const fonte = infosimples.criar({ env: process.env })
  console.log('Emitindo... (pode levar até', limite / 1000, 's)')
  const inicio = Date.now()
  try {
    const r = await fonte.consultar({ cpf, nome, nascimento, nomeMae, ufNascimento, signal: AbortSignal.timeout(limite) })
    const { dados, documentos, custoCentavos } = validarResposta('criminal', r, 5 * 1024 * 1024)
    console.log(`\nResultado: ${dados.resultado}  (${((Date.now() - inicio) / 1000).toFixed(1)} s, custo ${custoCentavos ?? '?'} centavos)`)
    console.log(`Emitida em ${dados.emitidaEm}, válida até ${dados.validaAte ?? '?'}, código ${dados.codigoValidacao ?? '?'}`)
    if (!process.argv.includes('--salvar')) {
      console.log(documentos.length ? `Comprovante recebido (${documentos.map(d => `${d.nome}, ${d.conteudo.length} bytes`).join('; ')}). Não foi salvo: use --salvar para gravar em dados/.` : 'Sem comprovante baixado.')
      return
    }
    for (const d of documentos) {
      const destino = path.join(__dirname, '..', 'dados', `teste-${d.nome}`)
      fs.mkdirSync(path.dirname(destino), { recursive: true, mode: 0o700 })
      fs.writeFileSync(destino, d.conteudo, { mode: 0o600 })
      console.log('Comprovante salvo EM CLARO em', destino, '- apague depois de conferir.')
    }
    if (!documentos.length) console.log('Sem comprovante baixado.')
  } catch (e) {
    console.log(`\nFalhou: ${e.codigo || e.message}${e.custoCentavos != null ? ` (cobrado: ${e.custoCentavos} centavos)` : ''}`)
    if (e.detalhe) console.log(`Resposta da fonte: ${e.detalhe}`)
    process.exitCode = 1
  }
})()
