'use strict'
// Infosimples — Antecedentes Criminais / Polícia Federal / Emitir (fonte: criminal).
// Documentação (área logada): https://api.infosimples.com/consultas/docs/antecedentes-criminais/pf/emit
//
//   FONTE_CRIMINAL=infosimples-pf
//   INFOSIMPLES_TOKEN=...
//   TEMPO_LIMITE_MS_CRIMINAL=90000      (a emissão pode passar de 30 s)
//
// A resposta HTTP traz o resultado em "code" no corpo. Pela documentação, são
// cobrados 200, 606, 607, 608, 611, 612, 619 e 620; os demais não.
const { exigirUrlSegura, requisitar, lerJson, requisitarBinario } = require('./http')
const { ErroFonte } = require('./contrato')

const ERROS = {
  601: 'credencial_recusada', 603: 'credencial_recusada',
  605: 'tempo_esgotado',
  606: 'dados_recusados_pela_fonte', 607: 'dados_recusados_pela_fonte', 608: 'dados_recusados_pela_fonte',
  611: 'dados_incompletos_na_fonte', 612: 'sem_resultado', 619: 'dados_alterados_na_fonte',
  622: 'consulta_repetida',
}
const ABRANGENCIA = 'Polícia Federal (SINIC): condenações com trânsito em julgado'

// "21/12/2023" -> "2023-12-21"
const isoDeBr = v => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(v || ''))
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined
}

function criar({ env }) {
  const url = exigirUrlSegura(env.INFOSIMPLES_URL || 'https://api.infosimples.com/api/v2/consultas/antecedentes-criminais/pf/emit', 'INFOSIMPLES_URL')
  const token = env.INFOSIMPLES_TOKEN
  if (!token) throw new Error('Defina INFOSIMPLES_TOKEN')
  const limiteMs = Number(env.TEMPO_LIMITE_MS_CRIMINAL || env.TEMPO_LIMITE_MS || 90000)
  // Pede à Infosimples que desista um pouco antes do nosso próprio limite.
  const timeoutSegundos = String(Math.max(Math.floor(limiteMs / 1000) - 5, 10))
  const limiteDocumento = Number(env.LIMITE_DOCUMENTO_BYTES || 5 * 1024 * 1024)

  return {
    nome: 'infosimples-pf',
    async consultar({ cpf, nome, nascimento, nomeMae, ufNascimento, signal }) {
      // birthdate é obrigatório e a chamada pode ser cobrada: não chama sem ele.
      if (!nascimento) throw new ErroFonte('nascimento_obrigatorio')
      // Teste real (18/12/2026): sem nome da mãe a PF recusou e a chamada foi cobrada.
      if (!nomeMae) throw new ErroFonte('nome_mae_obrigatorio')
      const form = new URLSearchParams({ token, nome, birthdate: nascimento, cpf, timeout: timeoutSegundos })
      form.set('nome_mae', nomeMae)
      if (ufNascimento) form.set('uf_nascimento', ufNascimento)

      const r = await requisitar(url, {
        metodo: 'POST',
        cabecalhos: { 'content-type': 'application/x-www-form-urlencoded' },
        corpoBruto: form.toString(),
        signal,
      })
      const j = await lerJson(r)
      const preco = Number.parseFloat(j?.header?.price)
      const custoCentavos = Number.isFinite(preco) ? Math.round(preco * 100) : undefined

      let dados
      if (j?.code === 200) {
        const d = Array.isArray(j.data) ? j.data[0] : null
        const emitidaEm = isoDeBr(d?.emissao_data)
        if (!d || typeof d.conseguiu_emitir_certidao_negativa !== 'boolean' || !emitidaEm) throw new ErroFonte('resposta_invalida')
        dados = {
          // Não emitir a negativa NÃO quer dizer que consta registro (documentação da fonte).
          resultado: d.conseguiu_emitir_certidao_negativa ? 'nada_consta' : 'nao_emitida',
          abrangencia: ABRANGENCIA,
          emitidaEm,
          ...(d.certidao_codigo || d.numero ? { codigoValidacao: String(d.certidao_codigo || d.numero) } : {}),
          ...(isoDeBr(d.validade_data) ? { validaAte: isoDeBr(d.validade_data) } : {}),
          ...(typeof d.mensagem === 'string' ? { mensagem: d.mensagem.slice(0, 1000) } : {}),
        }
      } else if (j?.code === 620) {
        // "A consulta não pode ser realizada pelo site ... Entre em contato com um posto de atendimento."
        dados = { resultado: 'nao_emitida', abrangencia: ABRANGENCIA, emitidaEm: new Date().toISOString().slice(0, 10) }
      } else {
        const erro = new ErroFonte(ERROS[j?.code] || (Number.isInteger(j?.code) ? 'fonte_indisponivel' : 'resposta_invalida'))
        if (j?.header?.billable === true) erro.custoCentavos = custoCentavos ?? null // erro cobrado: entra nas métricas
        // Texto da fonte só para diagnóstico em tela; o serviço grava apenas o código.
        erro.detalhe = `${j?.code}: ${Array.isArray(j?.errors) ? j.errors.join('; ') : ''}`.slice(0, 300)
        throw erro
      }

      // Comprovante (HTML ou PDF). Falhar aqui não descarta a certidão já cobrada.
      const documentos = []
      const recibo = (Array.isArray(j.data) && j.data[0]?.site_receipt) || (Array.isArray(j.site_receipts) && j.site_receipts[0])
      if (typeof recibo === 'string') {
        try {
          exigirUrlSegura(recibo, 'site_receipt')
          const doc = await requisitarBinario(recibo, { signal, seguirRedirecionamento: true }, limiteDocumento)
          const tipo = doc.tipo === 'application/pdf' ? 'application/pdf' : doc.tipo === 'text/html' ? 'text/html' : null
          if (tipo) documentos.push({ tipo, nome: `certidao-pf.${tipo === 'application/pdf' ? 'pdf' : 'html'}`, conteudo: doc.conteudo })
        } catch { /* fica sem comprovante; o alerta comprovante_ausente avisa */ }
      }
      return { dados, documentos, custoCentavos }
    },
  }
}

module.exports = { criar }
