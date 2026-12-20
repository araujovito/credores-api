'use strict'
// Cópia de segurança do banco, consistente mesmo com o serviço no ar
// (VACUUM INTO do SQLite). O banco já é cifrado campo a campo; as chaves
// (.env) NÃO entram na cópia e precisam de guarda separada.
//
//   npm run backup                      -> <projeto>/backups/credores-AAAAMMDD-HHMMSS.db
//   (BANCO e BACKUP_DIR relativos valem a partir da raiz do projeto)
//   BACKUP_DIR=/caminho npm run backup
//   BACKUP_MANTER_DIAS=7                (padrão: 7, nunca mais que RETENCAO_ANALISE_DIAS)
//
// Cópias antigas são apagadas: uma cópia guardada além do prazo de retenção
// manteria dados que o expurgo já eliminou do banco.
const fs = require('node:fs')
const path = require('node:path')
const arquivoEnv = path.join(__dirname, '..', '.env')
if (fs.existsSync(arquivoEnv)) process.loadEnvFile(arquivoEnv)
const { DatabaseSync } = require('node:sqlite')

function fazerBackup(env = process.env, agora = new Date()) {
  const banco = path.resolve(path.join(__dirname, '..'), env.BANCO || 'dados/credores.db')
  if (!fs.existsSync(banco)) throw new Error(`Banco não encontrado: ${banco}`)
  const pasta = path.resolve(path.join(__dirname, '..'), env.BACKUP_DIR || 'backups')
  const retencao = Number(env.RETENCAO_ANALISE_DIAS || 30)
  const manter = Math.min(Number(env.BACKUP_MANTER_DIAS || 7), retencao)
  if (!Number.isFinite(manter) || manter < 1) throw new Error('BACKUP_MANTER_DIAS deve ser um número de dias >= 1')
  fs.mkdirSync(pasta, { recursive: true, mode: 0o700 })
  const carimbo = agora.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
  const destino = path.join(pasta, `credores-${carimbo}.db`)
  const db = new DatabaseSync(banco)
  try {
    db.exec('pragma busy_timeout = 10000')
    db.prepare('vacuum into ?').run(destino)
  } finally { db.close() }
  fs.chmodSync(destino, 0o600)
  const corte = agora.getTime() - manter * 86_400_000
  const apagados = fs.readdirSync(pasta).filter(n => /^credores-\d{8}-\d{6}\.db$/.test(n))
    .map(n => path.join(pasta, n)).filter(a => a !== destino && fs.statSync(a).mtimeMs < corte)
  for (const a of apagados) fs.rmSync(a)
  return { destino, bytes: fs.statSync(destino).size, apagados: apagados.length, manterDias: manter }
}

if (require.main === module) {
  try {
    const r = fazerBackup()
    console.log(`Backup em ${r.destino} (${r.bytes} bytes). Cópias antigas apagadas: ${r.apagados}. Guardadas por ${r.manterDias} dia(s).`)
    console.log('Lembrete: as chaves do .env não estão na cópia. Sem CHAVE_CIFRA o backup é ilegível.')
  } catch (e) { console.error('Backup falhou:', e.message); process.exit(1) }
}

module.exports = { fazerBackup }
