'use strict'
// Etapa 2 do roteiro: custo por relatório completo e comparação com a Jusfy.
// Uso: node scripts/custos.js precos.json   (modelo em docs/precos.modelo.json)
const fs = require('node:fs')

function custoFonte(p, analises) {
  const chamadas = Math.ceil(analises * (p.chamadasPorAnalise ?? 1) * (1 + (p.taxaTentativasSemResultado ?? 0)))
  const cobradas = Math.max(0, chamadas - (p.franquiaChamadas ?? 0))
  const variavel = cobradas * p.precoPorChamada
  return { chamadas, custo: Math.max(variavel, p.minimoMensal ?? 0) + (p.mensalidade ?? 0) }
}

function custoJusfy(plano, analises) {
  const creditos = analises * plano.creditosPorAnalise
  const excedente = Math.max(0, creditos - plano.creditos)
  return { creditos, custo: plano.mensalidade + excedente * plano.precoCreditoExcedente }
}

function calcular(precos) {
  const faltando = []
  for (const [fonte, p] of Object.entries(precos.fornecedores)) if (typeof p.precoPorChamada !== 'number') faltando.push(`fornecedores.${fonte}.precoPorChamada`)
  for (const [nome, p] of Object.entries(precos.jusfy)) for (const c of ['mensalidade', 'creditos', 'creditosPorAnalise', 'precoCreditoExcedente']) if (typeof p[c] !== 'number') faltando.push(`jusfy.${nome}.${c}`)
  if (faltando.length) throw new Error('Preencha com valores cotados:\n  ' + faltando.join('\n  '))
  return precos.volumesMensais.map(analises => {
    const fontes = Object.fromEntries(Object.entries(precos.fornecedores).map(([f, p]) => [f, custoFonte(p, analises)]))
    const total = Object.values(fontes).reduce((s, f) => s + f.custo, 0)
    const jusfy = Object.fromEntries(Object.entries(precos.jusfy).map(([n, p]) => [n, custoJusfy(p, analises)]))
    return { analises, fontes, total, porRelatorio: total / analises, jusfy }
  })
}

if (require.main === module) {
  const arquivo = process.argv[2]
  if (!arquivo) { console.error('Uso: node scripts/custos.js precos.json'); process.exit(2) }
  try {
    const brl = v => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
    for (const r of calcular(JSON.parse(fs.readFileSync(arquivo, 'utf8')))) {
      console.log(`\n${r.analises} análises/mês: fornecedores ${brl(r.total)} (${brl(r.porRelatorio)} por relatório completo)`)
      for (const [f, c] of Object.entries(r.fontes)) console.log(`  ${f.padEnd(11)} ${String(c.chamadas).padStart(5)} chamadas  ${brl(c.custo)}`)
      for (const [n, j] of Object.entries(r.jusfy)) console.log(`  Jusfy ${n.padEnd(12)} ${String(j.creditos).padStart(5)} créditos  ${brl(j.custo)}`)
    }
  } catch (e) { console.error(e.message); process.exit(1) }
}

module.exports = { calcular }
