'use strict'
// Serpro — Consulta CPF v3 (fonte: cadastro).
// Documentação: https://apicenter.estaleiro.serpro.gov.br/documentacao/consulta-cpf/
//
//   FONTE_CADASTRO=serpro
//   SERPRO_URL=https://gateway.apiserpro.serpro.gov.br         (padrão)
//   SERPRO_CAMINHO=/consulta-cpf-df/v3                           (Trial: /consulta-cpf-df-trial/v3)
//   SERPRO_CONSUMER_KEY=...  SERPRO_CONSUMER_SECRET=...           (OAuth client_credentials)
//   SERPRO_TOKEN=...          (alternativa só para o ambiente Trial, que usa token fixo)
//
// A API exige CPF e data de nascimento (/cpf/{ni}/{DDMMAAAA}). Cobrança, segundo
// a documentação: 200, 206 e 404 são cobrados; 400, 401, 403 e 5xx não.
const { exigirUrlSegura, requisitar, lerJson } = require('./http')
const { ErroFonte } = require('./contrato')

const ERROS_404 = { CPF_INEXISTENTE: 'cpf_inexistente', DATA_NASCIMENTO_DIVERGENTE: 'nascimento_divergente' }

function criar({ env }) {
  const base = exigirUrlSegura(env.SERPRO_URL || 'https://gateway.apiserpro.serpro.gov.br', 'SERPRO_URL')
  const caminho = (env.SERPRO_CAMINHO || '/consulta-cpf-df/v3').replace(/\/$/, '')
  const chave = env.SERPRO_CONSUMER_KEY, segredo = env.SERPRO_CONSUMER_SECRET, tokenFixo = env.SERPRO_TOKEN
  if (!tokenFixo && !(chave && segredo)) throw new Error('Defina SERPRO_CONSUMER_KEY e SERPRO_CONSUMER_SECRET (ou SERPRO_TOKEN no Trial)')

  let token = null, expiraEm = 0, renovando = null

  async function obterToken(signal, forcar = false) {
    if (tokenFixo) return tokenFixo
    if (!forcar && token && Date.now() < expiraEm) return token
    // Várias análises simultâneas compartilham a mesma renovação.
    renovando ??= (async () => {
      try {
        const r = await requisitar(new URL('/token', base), {
          metodo: 'POST',
          cabecalhos: {
            authorization: 'Basic ' + Buffer.from(`${chave}:${segredo}`).toString('base64'),
            'content-type': 'application/x-www-form-urlencoded',
          },
          corpoBruto: 'grant_type=client_credentials',
          signal,
        })
        const j = await lerJson(r)
        if (typeof j.access_token !== 'string') throw new ErroFonte('credencial_recusada')
        token = j.access_token
        const validade = Number.isFinite(j.expires_in) ? j.expires_in : 3600
        expiraEm = Date.now() + Math.max(validade - 60, 30) * 1000
        return token
      } finally { renovando = null }
    })()
    return renovando
  }

  return {
    nome: 'serpro',
    async consultar({ cpf, nascimento, signal }) {
      // Sem nascimento a API responderia erro de qualquer forma: não gasta a chamada.
      if (!nascimento) throw new ErroFonte('nascimento_obrigatorio')
      const [a, m, d] = nascimento.split('-')
      const url = new URL(`${caminho}/cpf/${cpf}/${d}${m}${a}`, base)

      let r
      for (const forcar of [false, true]) {
        r = await requisitar(url, {
          cabecalhos: { authorization: `Bearer ${await obterToken(signal, forcar)}` },
          aceitar: [400, 401, 404, 422, 451],
          signal,
        })
        if (r.status !== 401 || tokenFixo) break // 401: token vencido, renova uma vez
      }
      if (r.status === 401) throw new ErroFonte('credencial_recusada')
      if (r.status === 422 || r.status === 451) throw new ErroFonte('titular_menor_de_idade')
      if (r.status === 400) throw new ErroFonte('dados_recusados_pela_fonte')
      const j = await lerJson(r)
      if (r.status === 404) throw new ErroFonte(ERROS_404[j?.erro] || 'sem_resultado')

      const n = String(j?.nascimento || '')
      if (j?.ni !== cpf || !/^\d{8}$/.test(n)) throw new ErroFonte('resposta_invalida')
      return {
        dados: {
          nome: j.nome,
          nascimento: `${n.slice(4)}-${n.slice(2, 4)}-${n.slice(0, 2)}`,
          situacao: j.situacao?.descricao,
          ...(j.nomeSocial ? { nomeSocial: j.nomeSocial } : {}),
          ...(r.status === 206 ? { parcial: true } : {}),
        },
      }
    },
  }
}

module.exports = { criar }
