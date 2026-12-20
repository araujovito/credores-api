'use strict'
// Contrato entre o serviço e cada fornecedor.
//
// Um módulo de fornecedor exporta criar({ fonte, env }) e devolve:
//   { nome: string, consultar(pedido) => Promise<{ dados, documentos? }> }
//
// pedido = { cpf, nome, nascimento?, nomeMae?, idempotencia, signal, cenario? }
//   idempotencia: chave estável por (operação, fonte). Repassar ao fornecedor
//                 (ex.: cabeçalho Idempotency-Key) evita cobrança em dobro.
//   signal: AbortSignal acionado quando o tempo limite estoura.
//
// documentos = [{ tipo: 'application/pdf', nome: 'certidao.pdf', conteudo: Buffer }]
//   Documento original emitido pela fonte (certidão, comprovante, relatório).
//
// dados, conforme a fonte:
//   cadastro:   { nome, nascimento: 'AAAA-MM-DD', situacao }
//   criminal:   { resultado: 'nada_consta' | 'consta' | 'nao_emitida', abrangencia, emitidaEm: 'AAAA-MM-DD', codigoValidacao?, validaAte? }
//               nao_emitida: a fonte não emitiu a certidão online; NÃO significa que há registro.
//   financeiro: { registros: [{ id, credor, data: 'AAAA-MM-DD', valorCentavos: inteiro | null }] }
//   judicial:   { completo: boolean, processos: [{ numeroCnj, polo, classe, situacao, parteNome }] }
//               completo=false quando nem todas as páginas foram percorridas.
//               identificadoPor? 'cpf' | 'nome': como a parte foi ligada ao titular.
//               tribunal?, origens? ['cpf'|'nome'], ultimaPublicacao? 'AAAA-MM-DD': quando a fonte informa.
//               cobertura? [{ tribunal, meio: 'cpf'|'nome'|'certidao', situacao: 'ok'|'falha', erro?, quantidade?, certidao? }]
//                 o que foi consultado e o que falhou; certidao = { consta: boolean, numero?, emitidaEm?, validaAte? }.
//
//   dividas:    { pgfn: Parte, trabalhista: Parte }, Parte = { situacao: 'ok'|'falha', consta?, erro?, ... }
//               pgfn: totalCentavos (null se ilegível); trabalhista: totalProcessos, processos[]
//
// custoCentavos? (na resposta): custo informado pelo fornecedor, vai para as métricas.

class ErroFonte extends Error {
  constructor(codigo, mensagem) { super(mensagem || codigo); this.codigo = codigo }
}

const TIPOS_DOCUMENTO = new Set(['application/pdf', 'image/png', 'image/jpeg', 'text/html', 'application/json', 'text/plain'])
const data = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v))
const texto = v => typeof v === 'string' && v.trim().length > 0 && v.length <= 500
const opcional = (v, f) => v === undefined || v === null || f(v)

const VALIDADORES = {
  cadastro: d => texto(d.nome) && data(d.nascimento) && texto(d.situacao) && opcional(d.anoObito, v => Number.isInteger(v) || texto(v)),
  criminal: d => ['nada_consta', 'consta', 'nao_emitida'].includes(d.resultado) && texto(d.abrangencia) && data(d.emitidaEm) &&
    opcional(d.codigoValidacao, texto) && opcional(d.validaAte, data),
  financeiro: d => Array.isArray(d.registros) && d.registros.length <= 1000 && d.registros.every(r =>
    opcional(r.id, texto) && opcional(r.tipo, texto) && texto(r.credor) && data(r.data) &&
    (r.valorCentavos === null || (Number.isSafeInteger(r.valorCentavos) && r.valorCentavos >= 0))),
  judicial: d => typeof d.completo === 'boolean' && Array.isArray(d.processos) && d.processos.length <= 5000 && d.processos.every(p =>
    texto(p.numeroCnj) && texto(p.polo) && opcional(p.classe, texto) && opcional(p.situacao, texto) && opcional(p.parteNome, texto) &&
    opcional(p.identificadoPor, v => ['cpf', 'nome'].includes(v)) && opcional(p.tribunal, texto)) &&
    opcional(d.cobertura, c => Array.isArray(c) && c.length <= 50 && c.every(x =>
      texto(x?.tribunal) && ['cpf', 'nome', 'certidao'].includes(x.meio) &&
      ((x.situacao === 'falha' && texto(x.erro)) || x.situacao === 'ok') &&
      opcional(x.quantidade, Number.isInteger) &&
      opcional(x.certidao, ce => typeof ce.consta === 'boolean' && opcional(ce.listas, l => Array.isArray(l) && l.length <= 10 && l.every(texto)) && opcional(ce.listasNaoConsultadas, Number.isInteger)))),
  dividas: d => ['pgfn', 'trabalhista'].every(k => d[k] && (
    (d[k].situacao === 'falha' && texto(d[k].erro)) ||
    (d[k].situacao === 'ok' && typeof d[k].consta === 'boolean'))) &&
    (d.pgfn.totalCentavos === undefined || d.pgfn.totalCentavos === null || Number.isSafeInteger(d.pgfn.totalCentavos)) &&
    (d.trabalhista.situacao !== 'ok' || (Number.isInteger(d.trabalhista.totalProcessos) && Array.isArray(d.trabalhista.processos))) &&
    opcional(d.estadualRj, e => (e.situacao === 'falha' && texto(e.erro)) || (e.situacao === 'ok' && typeof e.consta === 'boolean' && opcional(e.registros, Number.isInteger))),
}

function validarResposta(fonte, resposta, limiteDocumentoBytes) {
  if (!resposta || typeof resposta !== 'object' || !resposta.dados || !VALIDADORES[fonte](resposta.dados)) {
    throw new ErroFonte('resposta_invalida')
  }
  const documentos = resposta.documentos ?? []
  if (!Array.isArray(documentos) || documentos.length > 10) throw new ErroFonte('resposta_invalida')
  for (const doc of documentos) {
    if (!TIPOS_DOCUMENTO.has(doc.tipo) || !texto(doc.nome) || !Buffer.isBuffer(doc.conteudo) ||
        doc.conteudo.length === 0 || doc.conteudo.length > limiteDocumentoBytes) {
      throw new ErroFonte('documento_invalido')
    }
  }
  const custo = resposta.custoCentavos
  const custoCentavos = Number.isSafeInteger(custo) && custo >= 0 ? custo : null
  return { dados: resposta.dados, documentos, custoCentavos }
}

module.exports = { ErroFonte, validarResposta, TIPOS_DOCUMENTO }
