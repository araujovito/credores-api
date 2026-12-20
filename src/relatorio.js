'use strict'
// Relatório da análise em uma página HTML, para quem revisa ler sem abrir o
// JSON. Não decide nada: organiza o que a análise já tem. Todo texto vem de
// terceiros (tribunais, diário, operadores) e passa por esc(); a página não
// carrega nada de fora e não tem script.

const esc = v => (['string', 'number', 'boolean'].includes(typeof v) ? String(v) : '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const data = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? `${v.slice(8, 10)}/${v.slice(5, 7)}/${v.slice(0, 4)}` : '—')

const FONTES = { cadastro: 'Cadastro (CPF)', criminal: 'Certidão criminal', financeiro: 'Negativações', judicial: 'Processos judiciais', dividas: 'Dívidas (União e trabalhistas)' }
const IDENTIDADE = {
  confirmado: ['ok', 'Do titular (confirmado)'],
  provavel: ['aviso', 'Provavelmente do titular'],
  homonimo_provavel: ['erro', 'Provável homônimo'],
  sem_sinal: ['aviso', 'Identidade a conferir'],
}
const SINAIS = {
  identificado_por_cpf: 'achado pelo CPF', declarado_pelo_titular: 'declarado pelo titular', cpf_no_texto: 'CPF do titular no texto de uma publicação',
  conferido_na_revisao: 'conferido na revisão', cpf_parcial_no_texto: 'CPF mascarado compatível no texto', advogado_em_comum: 'advogado em comum com processo confirmado',
  outro_cpf_junto_ao_nome: 'CPF de outra pessoa junto do nome',
}
const SITUACAO = { ativo: ['aviso', 'Ativo'], encerrado: ['ok', 'Encerrado'], indefinida: ['neutro', 'Situação indefinida'], nao_encontrado: ['neutro', 'Não está no DataJud'], falha: ['erro', 'Consulta falhou'] }
const rotulo = (tabela, chave) => (Object.hasOwn(tabela, chave) ? tabela[chave] : ['neutro', String(chave)])
const soDigitos = n => String(n ?? '').replace(/\D/g, '')
const selo = ([tipo, rotulo]) => `<span class="selo ${tipo}">${esc(rotulo)}</span>`

function processoHtml(p, extra = {}) {
  const ident = extra.identidade
  const partes = (extra.partes ?? []).map(x => `${esc(x.polo)}: ${esc(x.nome)}`).join(' · ')
  const linhas = [
    ['Tribunal', [p.tribunal, extra.orgaoJulgador].filter(Boolean).map(esc).join(' — ')],
    ['Classe', esc(extra.classe ?? p.classe)],
    ['Assunto', (extra.assuntos ?? []).map(esc).join('; ')],
    ['Partes', partes],
    ['Ajuizado em', extra.ajuizadoEm ? data(extra.ajuizadoEm) : ''],
    ['Último andamento', extra.ultimoMovimento ? `${data(extra.ultimoMovimento.data)} — ${esc(extra.ultimoMovimento.nome)}` : ''],
    ['Como foi achado', esc({ cpf: 'busca pelo CPF', nome: 'busca pelo nome', declaracao: 'declaração do titular' }[p.identificadoPor ?? 'cpf'])],
    ['Sinais de identidade', (ident?.sinais ?? []).map(s => esc(SINAIS[s] ?? s)).join('; ') + (ident?.advogadoEmComum ? ` (${esc(ident.advogadoEmComum.nome)}, OAB ${esc(ident.advogadoEmComum.oab)}, com ${esc(ident.advogadoEmComum.com)})` : '')],
  ].filter(([, v]) => v)
  const publicacoes = (extra.publicacoes ?? []).map(pub => `
      <details><summary>${data(pub.data)} — ${esc(pub.documento ?? pub.tipo ?? 'Publicação')}${pub.orgao ? ` · ${esc(pub.orgao)}` : ''}</summary><pre>${esc(pub.texto)}${pub.cortado ? '\n[…texto cortado]' : ''}</pre></details>`).join('')
  return `
    <article class="processo">
      <h3>${esc(p.numeroCnj)} <small>titular como ${esc(p.polo)}</small></h3>
      <p>${ident ? selo(rotulo(IDENTIDADE, ident.conclusao)) : (p.revisarIdentidade ? selo(IDENTIDADE.sem_sinal) : '')}
         ${extra.situacao === 'falha' && extra.erro === 'nao_consultado' ? selo(['neutro', 'Não consultado nesta rodada']) : extra.situacao ? selo(rotulo(SITUACAO, extra.situacao)) : selo(['neutro', 'Situação ainda não consultada'])}
         ${p.naoDeclarado ? selo(['aviso', 'Não declarado pelo titular']) : ''}</p>
      ${extra.resumo?.texto ? `<p class="resumo">${esc(extra.resumo.texto)}</p>` : ''}
      ${extra.resumo?.desfecho?.trecho ? `<p class="meta">Trecho que baseou o desfecho estimado${extra.resumo.desfecho.documento ? ` (${esc(extra.resumo.desfecho.documento)})` : ''}: “${esc(extra.resumo.desfecho.trecho)}”</p>` : ''}
      <table>${linhas.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${v}</td></tr>`).join('')}</table>
      ${extra.erroPublicacoes ? `<p class="meta">Publicações e conferência de identidade não obtidas (${esc(extra.erroPublicacoes)}): repetir a busca de andamentos.</p>` : ''}
      ${publicacoes ? `<h4>Decisões e despachos publicados (${Number(extra.totalPublicacoes ?? (extra.publicacoes ?? []).length) || 0}${extra.publicacoesParciais ? ' ou mais' : ''} no diário; os mais recentes abaixo)</h4>${publicacoes}` : ''}
    </article>`
}

const reais = c => Number.isFinite(c) ? (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }) : 'valor não informado'
const dia = d => /^\d{4}-\d{2}-\d{2}/.test(String(d ?? '')) ? String(d).slice(0, 10).split('-').reverse().join('/') : esc(d ?? '—')
const consta = p => !p ? '' : p.situacao === 'falha' ? `não respondeu (${esc(p.erro)})` : p.consta ? 'CONSTA' : 'nada consta'

// O que cada fonte devolveu, em uma ou duas linhas: o relatório precisa bastar
// para quem revisa, sem abrir o JSON da análise.
function detalheFonte(fonte, d, resumo) {
  const linhas = []
  if (fonte === 'cadastro') {
    linhas.push(`Nome na Receita: ${esc(d.nome)} · nascimento ${dia(d.nascimento)} · situação do CPF: ${esc(d.situacao)}${d.anoObito ? ` · óbito em ${esc(d.anoObito)}` : ''}`)
  } else if (fonte === 'criminal') {
    linhas.push(`${esc({ nada_consta: 'Nada consta', consta: 'CONSTA', nao_emitida: 'Certidão não emitida' }[d.resultado] ?? d.resultado)} · abrangência: ${esc(d.abrangencia)} · emitida em ${dia(d.emitidaEm)}${d.validaAte ? ` · válida até ${dia(d.validaAte)}` : ''}${d.codigoValidacao ? ` · código ${esc(d.codigoValidacao)}` : ''}`)
  } else if (fonte === 'financeiro') {
    const f = resumo.financeiro ?? {}
    linhas.push(`${Number(f.registrosUnicos) || 0} registro(s) · total ${reais(f.totalCentavos)}${f.totalParcial ? ' (parcial: há registro sem valor)' : ''}`)
    for (const r of (Array.isArray(d.registros) ? d.registros : []).slice(0, 30)) linhas.push(`${dia(r.data)} · ${esc(r.credor)} · ${reais(r.valorCentavos)}${r.tipo ? ` · ${esc(r.tipo)}` : ''}`)
  } else if (fonte === 'dividas') {
    const v = resumo.dividas ?? d
    if (v.pgfn) linhas.push(`Dívida ativa da União (PGFN): ${consta(v.pgfn)}${v.pgfn.consta ? ` · ${reais(v.pgfn.totalCentavos)}` : ''}`)
    if (v.trabalhista) linhas.push(`Débitos trabalhistas (CNDT): ${consta(v.trabalhista)}`)
    if (v.estadualRj) linhas.push(`Dívida ativa do Estado do RJ: ${consta(v.estadualRj)}${v.estadualRj.consta && Number.isFinite(v.estadualRj.registros) ? ` · ${v.estadualRj.registros} registro(s)` : ''}`)
  }
  return linhas.length ? `<div class="meta">${linhas.join('<br>')}</div>` : ''
}

function relatorioHtml(a) {
  const j = a.resumo?.judicial
  const processos = j ? [...j.reu, ...j.autor, ...j.outros] : []
  // Os números chegam com ou sem máscara conforme o fornecedor: casa pelos dígitos.
  const enriquecidos = new Map(Object.entries(a.andamentos?.processos ?? {}).map(([n, v]) => [soDigitos(n), v]))
  const grupo = (titulo, lista) => lista.length ? `<h2>${esc(titulo)} (${lista.length})</h2>${lista.map(p => processoHtml(p, enriquecidos.get(soDigitos(p.numeroCnj)))).join('')}` : ''
  const aConferir = processos.filter(p => p.revisarIdentidade).length
  const fontes = Object.entries(a.fontes ?? {}).map(([f, r]) => `<tr><th>${esc(FONTES[f] ?? f)}</th><td>${r.situacao === 'ok' ? selo(['ok', 'Consultada']) : selo(['erro', `Falhou: ${r.erro ?? r.situacao}`])}${r.situacao === 'ok' ? detalheFonte(f, r.dados ?? {}, a.resumo ?? {}) : ''}</td></tr>`).join('')
  const cobertura = (j?.cobertura ?? []).map(c => `<tr><td>${esc(c.tribunal)}</td><td>${esc({ cpf: 'pelo CPF', nome: 'pelo nome', certidao: 'certidão' }[c.meio] ?? c.meio)}</td><td>${c.situacao === 'ok' ? 'ok' : `falhou (${esc(c.erro)})`}</td><td>${c.certidao ? (c.certidao.consta ? `certidão positiva${Number.isInteger(c.certidao.listasNaoConsultadas) && c.certidao.listasNaoConsultadas > 0 ? ` (${c.certidao.listasNaoConsultadas} lista(s) não responderam)` : ''}` : 'certidão negativa') : esc(c.quantidade ?? '')}</td></tr>`).join('')
  const revisao = { pendente: ['aviso', 'Revisão pendente'], conferida: ['ok', 'Conferida'], contestada: ['erro', 'Contestada'] }[a.revisao?.situacao] ?? ['neutro', '—']
  // Análise não concluída não tem alertas nem fontes: dizer "nenhum alerta" seria enganoso.
  const alertasHtml = a.situacao !== 'concluida' ? '' : `<h2>O que pede atenção (${(a.alertas ?? []).length})</h2>
${(a.alertas ?? []).length ? `<ul class="alertas">${a.alertas.map(x => `<li><strong>${esc(FONTES[x.fonte] ?? x.fonte)}:</strong> ${esc(x.mensagem)}</li>`).join('')}</ul>` : '<p>Nenhum alerta.</p>'}`
  return `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Análise de credor — ${esc(a.titular?.nome)}</title>
<style>
  body { font: 15px/1.5 system-ui, sans-serif; color: #1b1f24; max-width: 60rem; margin: 2rem auto; padding: 0 1rem; }
  h1 { font-size: 1.5rem; margin-bottom: .2rem; } h2 { font-size: 1.15rem; margin-top: 2rem; border-bottom: 1px solid #d0d7de; padding-bottom: .2rem; }
  h3 { font-size: 1rem; margin: 0 0 .3rem; } h3 small { font-weight: normal; color: #57606a; } h4 { font-size: .9rem; margin: .8rem 0 .3rem; }
  table { border-collapse: collapse; width: 100%; } th, td { text-align: left; vertical-align: top; padding: .2rem .6rem .2rem 0; } th { width: 11rem; font-weight: 600; color: #57606a; }
  .processo { border: 1px solid #d0d7de; border-radius: 6px; padding: .8rem 1rem; margin: .8rem 0; break-inside: avoid; }
  .selo { display: inline-block; padding: 0 .5rem; border-radius: 1rem; font-size: .8rem; border: 1px solid; margin-right: .3rem; }
  .ok { color: #1a7f37; } .aviso { color: #9a6700; } .erro { color: #cf222e; } .neutro { color: #57606a; }
  .resumo { margin: .5rem 0; font-size: 1rem; }
  ul.alertas li { margin: .2rem 0; } pre { white-space: pre-wrap; font: 13px/1.45 ui-monospace, monospace; background: #f6f8fa; padding: .6rem; border-radius: 6px; }
  .meta, footer { color: #57606a; font-size: .85rem; } footer { margin-top: 2.5rem; border-top: 1px solid #d0d7de; padding-top: .6rem; }
  @media print { details { display: block; } details > summary { font-weight: 600; } }
</style></head><body>
<h1>Análise de credor</h1>
<p><strong>${esc(a.titular?.nome)}</strong> · CPF ${esc(a.titular?.cpfMascarado)} ${selo(revisao)}${a.demonstracao ? selo(['erro', 'DEMONSTRAÇÃO: dados fictícios']) : ''}</p>
<p class="meta">Análise ${esc(a.id)} · executada por ${esc(a.executadaPor)} em ${data(a.concluidaEm ?? a.criadaEm)} · os dados são apagados em ${data(a.expiraEm)}${a.revisao?.por ? ` · revisada por ${esc(a.revisao.por)} em ${data(a.revisao.em)}` : ''}</p>
${a.situacao !== 'concluida' ? `<p>${selo(['erro', `Análise não concluída (${a.situacao})`])}</p>` : ''}

${alertasHtml}
${a.revisao?.nota ? `<p><strong>Nota da revisão:</strong> ${esc(a.revisao.nota)}</p>` : ''}

${(a.decisoesIdentidade ?? []).length ? `<h2>Decisões de identidade</h2><ul class="alertas">${a.decisoesIdentidade.map(d => `<li>${data(d.em)} — ${esc(d.por)}: ${(d.itens ?? []).map(i => esc({ titular: 'confirmou', homonimo: 'descartou como homônimo', pendente: 'desfez a confirmação de', descarte_desfeito: 'desfez um descarte' }[i.decisao] ?? i.decisao) + (i.numero ? ` ${esc(i.numero)}` : '')).join('; ')}. <em>${esc(d.nota)}</em></li>`).join('')}</ul>` : ''}
${a.revisaoAnterior && a.revisao?.situacao === 'pendente' ? `<p class="meta">A revisão anterior (${esc(a.revisaoAnterior.situacao)}, por ${esc(a.revisaoAnterior.por)} em ${data(a.revisaoAnterior.em)}) foi reaberta por uma decisão de identidade posterior.</p>` : ''}

${fontes ? `<h2>Fontes consultadas</h2><table>${fontes}</table>` : ''}

${j?.panorama?.texto ? `<h2>Processos em resumo</h2><p class="resumo">${esc(j.panorama.texto)}</p>` : ''}
${j ? `<p class="meta">${j.quantidade} processo(s)${aConferir ? `, ${aConferir} com identidade a conferir` : ''}${a.homonimosDescartados ? `; ${a.homonimosDescartados} descartado(s) como de homônimo` : ''}.${a.andamentos ? ` Andamentos: ${esc({ pendente: 'busca em andamento', concluido: 'completos', parcial: 'parciais (repetir a busca)', interrompido: 'busca interrompida (repetir)' }[a.andamentos.situacao] ?? a.andamentos.situacao)}.` : ''}${j.completo ? '' : ' A lista pode estar incompleta.'}</p>` : ''}
${j ? grupo('Processos em que o titular é réu', j.reu) + grupo('Processos em que o titular é autor', j.autor) + grupo('Outros processos', j.outros) : ''}
${cobertura ? `<h2>Onde foi procurado</h2><table><tr><th>Tribunal</th><th>Busca</th><th>Resultado</th><th>Achados na busca</th></tr>${cobertura}</table>${a.homonimosDescartados ? '<p class="meta">Os achados são os da busca, antes dos descartes de homônimo.</p>' : ''}` : ''}

<footer>
  <p>Processo judicial não é condenação. O resumo e o desfecho de cada processo são montados automaticamente a partir dos andamentos e do texto publicado: são estimativas, a conferir na decisão. A situação de cada processo é estimada pelos andamentos do DataJud e não vale como certidão. O texto das decisões vem do Diário de Justiça Eletrônico Nacional e cobre só o que foi publicado; petições e documentos dos autos não aparecem. Processo achado só pelo nome pode ser de homônimo até ser confirmado.</p>
  <p>Documento interno, com dados pessoais: uso restrito à finalidade do termo de autorização.</p>
</footer>
</body></html>`
}

module.exports = { relatorioHtml }
