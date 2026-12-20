'use strict'

// Devolve só os 11 dígitos se o CPF for válido (dígitos verificadores
// conferidos); caso contrário, null.
function normalizarCpf(valor) {
  if (typeof valor !== 'string' && typeof valor !== 'number') return null
  const d = String(valor).replace(/[.\-\s]/g, '')
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return null
  for (const n of [9, 10]) {
    let soma = 0
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i)
    if (((soma * 10) % 11) % 10 !== Number(d[n])) return null
  }
  return d
}

// Para listagens e auditoria visual: esconde o início e os verificadores.
const mascararCpf = d => `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`

// Comparação de nomes que ignora acentos, caixa e espaços repetidos.
const normalizarNome = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toUpperCase().replace(/[^A-Z ]/g, ' ').replace(/\s+/g, ' ').trim()

// Chave para comparar nomes de pessoa entre fontes: além de acentos e caixa,
// ignora as partículas (de, da, do, dos, das, e), que os sistemas dos
// tribunais ora gravam, ora omitem.
const chaveNome = s => normalizarNome(s).split(' ').filter(p => !['DE', 'DA', 'DO', 'DOS', 'DAS', 'E'].includes(p)).join(' ')

module.exports = { normalizarCpf, mascararCpf, normalizarNome, chaveNome }
