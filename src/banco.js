'use strict'
const fs = require('node:fs')
const path = require('node:path')

// node:sqlite ainda emite ExperimentalWarning no Node 22; silenciamos só esse aviso.
const emitir = process.emitWarning
process.emitWarning = (aviso, ...resto) => {
  if (String(aviso).includes('SQLite')) return
  return emitir.call(process, aviso, ...resto)
}
const { DatabaseSync } = require('node:sqlite')
process.emitWarning = emitir

const ESQUEMA = `
create table if not exists autorizacoes (
  id text primary key,
  cpf_hmac text not null,
  dados blob not null,               -- cifrado: cpf, nome, finalidade
  escopos text not null,             -- JSON com as fontes autorizadas
  concedida_em text not null,        -- AAAA-MM-DD
  valida_ate text not null,          -- AAAA-MM-DD
  termo_sha256 text not null,
  termo_tipo text not null,
  termo blob not null,               -- cifrado: termo assinado
  registrada_por text not null,
  registrada_em integer not null,
  revogada_em integer,
  revogada_por text
);
create index if not exists autorizacoes_cpf on autorizacoes(cpf_hmac);

create table if not exists analises (
  id text primary key,
  id_operacao text not null unique,
  autorizacao_id text not null references autorizacoes(id) on delete cascade,
  cpf_hmac text not null,
  fontes text not null,
  situacao text not null check (situacao in ('executando','concluida','interrompida')),
  resultado blob,                    -- cifrado
  executada_por text not null,
  criada_em integer not null,
  concluida_em integer,
  expira_em integer not null,
  revisao text not null default 'pendente' check (revisao in ('pendente','conferida','contestada')),
  revisada_por text,
  revisada_em integer,
  revisao_nota blob                  -- cifrado
);
create index if not exists analises_cpf on analises(cpf_hmac);
create index if not exists analises_expira on analises(expira_em);

create table if not exists documentos (
  id text primary key,
  analise_id text not null references analises(id) on delete cascade,
  fonte text not null,
  tipo text not null,
  nome text not null,
  sha256 text not null,
  tamanho integer not null,
  conteudo blob not null             -- cifrado
);
create index if not exists documentos_analise on documentos(analise_id);

-- Processos acompanhados enquanto a autorização do titular vale (DataJud).
-- O número do processo, ligado ao titular, é dado pessoal: vai cifrado; o
-- HMAC dele só impede repetir o mesmo processo na mesma autorização.
create table if not exists monitorados (
  id text primary key,
  autorizacao_id text not null references autorizacoes(id) on delete cascade,
  cpf_hmac text not null,
  numero_hmac text not null,
  numero blob not null,              -- cifrado: número CNJ
  tribunal text not null,
  analise_id text,                   -- análise de origem (pode expirar antes)
  situacao text not null check (situacao in ('ativo','encerrado')),
  motivo_encerramento text,
  encerrado_em integer,
  criado_por text not null,
  criado_em integer not null,
  verificado_em integer,
  ultimo_erro text,
  total_movimentos integer,          -- sem uso: o total fica no estado cifrado
  ultimo_movimento_em text,          -- sem uso: idem (em claro, ajudaria a reencontrar o processo)
  ultima_novidade_em integer,
  estado blob,                       -- cifrado: resumo do DataJud
  unique (autorizacao_id, numero_hmac)
);
create index if not exists monitorados_fila on monitorados(situacao, verificado_em);
create index if not exists monitorados_cpf on monitorados(cpf_hmac);

create table if not exists monitoramento_eventos (
  id integer primary key,
  monitorado_id text not null references monitorados(id) on delete cascade,
  em integer not null,
  novos integer not null,
  detalhe blob not null              -- cifrado: andamentos novos
);
create index if not exists monitoramento_eventos_mon on monitoramento_eventos(monitorado_id);

-- Processo que uma pessoa conferiu e descartou como de homônimo: só os HMACs,
-- para que uma análise nova do mesmo titular não o traga de volta.
create table if not exists homonimos_descartados (
  cpf_hmac text not null,
  numero_hmac text not null,
  em integer not null,
  por text not null,
  primary key (cpf_hmac, numero_hmac)
);

-- Sem dado pessoal: serve para medir custo, falhas e tempo por fornecedor.
create table if not exists chamadas_fornecedor (
  id integer primary key,
  em integer not null,
  fonte text not null,
  fornecedor text not null,
  situacao text not null,
  codigo_erro text,
  duracao_ms integer not null,
  custo_centavos integer
);

create table if not exists auditoria (
  id integer primary key,
  em integer not null,
  operador text not null,
  acao text not null,
  alvo text,                         -- ids ou HMAC do CPF, nunca o CPF
  detalhe text
);
create index if not exists auditoria_em on auditoria(em);
`

function abrirBanco(arquivo) {
  if (arquivo !== ':memory:') fs.mkdirSync(path.dirname(arquivo), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(arquivo)
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on; pragma secure_delete = on; pragma busy_timeout = 5000;')
  db.exec(ESQUEMA)
  const colunas = db.prepare('pragma table_info(chamadas_fornecedor)').all().map(c => c.name)
  if (!colunas.includes('custo_centavos')) db.exec('alter table chamadas_fornecedor add column custo_centavos integer')
  // Quem repetiu uma análise interrompida também é executor (não pode revisá-la).
  if (!db.prepare('pragma table_info(analises)').all().some(c => c.name === 'reexecutada_por')) db.exec('alter table analises add column reexecutada_por text')
  // Processo confirmado como do titular: a marca fica no acompanhamento para valer depois que a análise expira.
  if (!db.prepare('pragma table_info(monitorados)').all().some(c => c.name === 'confirmado')) db.exec('alter table monitorados add column confirmado integer not null default 0')
  // Colunas que versões anteriores gravavam em claro: o dado agora fica só no estado cifrado.
  db.exec('update monitorados set total_movimentos = null, ultimo_movimento_em = null where total_movimentos is not null or ultimo_movimento_em is not null')
  if (arquivo !== ':memory:') fs.chmodSync(arquivo, 0o600)
  return db
}

function transacao(db, fn) {
  db.exec('begin immediate')
  try { const r = fn(); db.exec('commit'); return r } catch (e) { db.exec('rollback'); throw e }
}

module.exports = { abrirBanco, transacao }
