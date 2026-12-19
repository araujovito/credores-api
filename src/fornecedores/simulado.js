'use strict'
// Fornecedor fictício, aceito apenas com MODO=demonstracao.
// Cenários: normal, vazio, falha, lento, duplicado, homonimo.
const { ErroFonte } = require('./contrato')

const CENARIOS = ['normal', 'vazio', 'falha', 'lento', 'duplicado', 'homonimo']

// PDF mínimo válido (texto ASCII), para exercitar a obtenção de documentos.
function pdfSimples(linhas) {
  const esc = s => s.replace(/[\\()]/g, c => '\\' + c).replace(/[^\x20-\x7e]/g, '?')
  const texto = linhas.map((l, i) => `BT /F1 12 Tf 60 ${760 - i * 20} Td (${esc(l)}) Tj ET`).join('\n')
  const objetos = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(texto)} >>\nstream\n${texto}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let pdf = '%PDF-1.4\n'
  const posicoes = objetos.map((obj, i) => { const p = Buffer.byteLength(pdf); pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`; return p })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 ${objetos.length + 1}\n0000000000 65535 f \n` + posicoes.map(p => `${String(p).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${objetos.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(pdf, 'latin1')
}

const hoje = () => new Date().toISOString().slice(0, 10)

const RESPOSTAS = {
  cadastro: ({ nome }) => ({ dados: { nome: nome || 'Marina Exemplo', nascimento: '1987-05-14', situacao: 'Regular' } }),
  criminal: ({ cenario }) => ({
    dados: { resultado: 'nada_consta', abrangencia: 'Justiça Federal (simulado)', emitidaEm: hoje(), codigoValidacao: 'DEMO-0000' },
    documentos: [{ tipo: 'application/pdf', nome: 'certidao-criminal-simulada.pdf', conteudo: pdfSimples([
      'CERTIDAO SIMULADA - SEM VALIDADE', `Emitida em ${hoje()}`, 'Resultado: nada consta', `Cenario: ${cenario}`,
    ]) }],
  }),
  financeiro: ({ cenario }) => ({ dados: { registros: cenario === 'vazio' ? [] : [
    { id: 'NEG-1', credor: 'Banco Exemplo', data: '2026-04-03', valorCentavos: 125050 },
    { id: 'NEG-2', credor: 'Loja Modelo', data: '2026-06-10', valorCentavos: 48099 },
    ...(cenario === 'duplicado' ? [
      { id: 'NEG-1', credor: 'Banco Exemplo', data: '2026-04-03', valorCentavos: 125050 },
      { id: 'NEG-3', credor: 'Financeira Teste', data: '2026-07-01', valorCentavos: null },
    ] : []),
  ] } }),
  dividas: ({ cenario }) => ({ dados: cenario === 'vazio'
    ? { pgfn: { situacao: 'ok', consta: false }, trabalhista: { situacao: 'ok', consta: false, totalProcessos: 0, processos: [] } }
    : { pgfn: { situacao: 'ok', consta: true, totalCentavos: 523410, tributarioCentavos: 523410, naoTributarioCentavos: 0, naturezas: ['IRPF (simulado)'] },
        trabalhista: cenario === 'falha' ? { situacao: 'falha', erro: 'fonte_indisponivel' } : { situacao: 'ok', consta: false, totalProcessos: 0, processos: [] } } }),
  judicial: ({ cenario, nome }) => ({ dados: {
    completo: cenario !== 'homonimo',
    processos: cenario === 'vazio' ? [] : [
      { numeroCnj: '0000001-00.2026.0.00.0000', polo: 'Autor', classe: 'Cobrança', situacao: 'Em andamento', parteNome: nome || 'Marina Exemplo' },
      { numeroCnj: '0000002-00.2026.0.00.0000', polo: 'Réu', classe: 'Execução', situacao: 'Arquivado', parteNome: nome || 'Marina Exemplo' },
      ...(cenario === 'homonimo' ? [
        { numeroCnj: '0000003-00.2026.0.00.0000', polo: 'Réu', classe: 'Monitória', situacao: 'Em andamento', parteNome: 'Marina Exemplo Souza' },
      ] : []),
    ],
  } }),
}

function criar({ fonte }) {
  return {
    nome: 'simulado',
    async consultar({ cenario = 'normal', nome, signal }) {
      if (!CENARIOS.includes(cenario)) throw new ErroFonte('cenario_desconhecido')
      if (cenario === 'falha' && ['criminal', 'financeiro'].includes(fonte)) throw new ErroFonte('indisponivel')
      if (cenario === 'lento' && fonte === 'judicial') {
        await new Promise((ok, falha) => {
          const t = setTimeout(ok, 60_000)
          signal?.addEventListener('abort', () => { clearTimeout(t); falha(new ErroFonte('tempo_esgotado')) })
        })
      }
      return RESPOSTAS[fonte]({ cenario, nome })
    },
  }
}

module.exports = { criar, CENARIOS, pdfSimples }
