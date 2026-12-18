'use strict'
const { FONTES } = require('../config')

// Monta um fornecedor por fonte. Falha na partida se um módulo real estiver
// mal configurado (URL, token): melhor não subir do que consultar errado.
function carregarFornecedores(config) {
  const fornecedores = {}
  for (const fonte of FONTES) {
    const escolha = config.fontes[fonte]
    if (escolha === 'desativada') { fornecedores[fonte] = null; continue }
    const modulo = require(`./${escolha}`)
    fornecedores[fonte] = modulo.criar({ fonte, env: config.env })
  }
  return fornecedores
}

module.exports = { carregarFornecedores }
