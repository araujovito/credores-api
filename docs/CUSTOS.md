# Custos: o que é público (levantado em 18/12/2026)

Objetivo: saber se montar as consultas por conta própria sai mais barato que a Jusfy, que já é paga. Abaixo, só valores publicados, com a fonte. O que não é público está marcado como tal.

## Jusfy ([jusfy.com.br/planos](https://jusfy.com.br/planos))

| Plano | Mensalidade (a partir do 4º mês) | Créditos de "Consultas Legais" |
|---|---|---|
| Core | R$ 77 | 5 |
| Ultimate | R$ 117 | 20 |
| Black | R$ 227 | 60 |

- Promoção de R$ 29,90 por mês nos 3 primeiros meses, só para novas assinaturas.
- Créditos por consulta: Restrição de crédito 3, Processos 1, Situação cadastral 1. **Uma análise equivalente a esta API custa cerca de 5 créditos.** Antecedentes criminais não aparecem na tabela.
- Créditos extras podem ser comprados na plataforma, mas **o preço não é público**. Créditos não acumulam de um mês para o outro.
- O roteiro original fala em 240 e 400 créditos. Esses números não aparecem nos planos públicos, então provavelmente são do plano que vocês já contratam. Usar os números da fatura real.

Na Jusfy, 30 análises custam cerca de 150 créditos e 50 análises, cerca de 250. O plano Black cobre 60, então o restante sai pelo preço dos créditos extras.

## Fornecedores diretos

> Situação em 20/12/2026: cadastro, certidão criminal, dívidas e processos rodam pela Infosimples e por bases públicas gratuitas (DJEN, DataJud, TCU). Serpro e Escavador ficaram como alternativas não contratadas; a tabela abaixo registra o que era público sobre cada um quando a comparação foi feita.

| Fornecedor | Fonte | O que é público |
|---|---|---|
| Infosimples ([preços](https://infosimples.com/consultas/precos/)) | criminal (certidão PF) e, possivelmente, outras | Sem adesão. **R$ 100 de crédito grátis por 30 dias.** Pré-pago (PIX ou boleto). Consumo mínimo de R$ 100/mês, compartilhado entre todos os serviços, que não é cobrado além do consumo. Faixa inicial de cerca de R$ 0,22 por consulta (1 a 500), e algumas APIs têm adicional de R$ 0,04. O preço específico da certidão PF não é publicado. |
| Serpro Consulta CPF | cadastro | Preço não público: a loja recusou acesso automático. |
| Escavador API v2 | judicial | Preço só no painel, para quem tem conta. A API informa o custo real de cada chamada (`Creditos-Utilizados`), e esta API registra esse valor nas métricas. |
| Serasa | financeiro | Preço só pelo comercial. |

## Custo real medido (18/12/2026, Infosimples)

Uma análise completa com cadastro (Receita/CPF), certidão criminal (PF) e dívidas (PGFN + CNDT) custou **R$ 1,10** e levou 19 s (sem a fonte judicial; com `processos-rj` são ≈ R$ 1,88, e ≈ R$ 2,42 com CNIA e dívida ativa do RJ):

| Fonte | Custo por consulta |
|---|---|
| cadastro (Receita/CPF) | R$ 0,26 |
| criminal (PF) | R$ 0,26 |
| dívidas (PGFN R$ 0,32 + CNDT R$ 0,26) | R$ 0,58 |

Em volume: 30 análises custam cerca de R$ 33 e 50 análises, cerca de R$ 55. Como a **franquia mínima da Infosimples é R$ 100/mês** (consumo, não taxa), até cerca de 90 análises por mês sem a fonte judicial (≈ 53 com ela) o custo efetivo fica em R$ 100. Processos passaram a sair pelo módulo próprio `processos-rj` (20/12/2026); faltam e negativações (Serasa; não existe na Infosimples).

## Conta refeita: a empresa já tem Serasa (18/12/2026)

A negativação sai pelo contrato da Serasa que a empresa já tem. Como entra igual em todas as combinações, ela não muda a comparação e fica fora da tabela. Valores em reais com o crédito da Jusfy a R$ 3,78 (plano Black).

| Combinação | 30 análises | 50 análises | Consultas |
|---|---|---|---|
| A. Jusfy (cadastro + processos) | 60 créditos (≈ R$ 227) | 100 créditos (≈ R$ 378) | cadastro, processos |
| B. Infosimples + Jusfy só para processos | 30 créditos + R$ 100 (≈ R$ 213) | 50 créditos + R$ 100 (≈ R$ 289) | + criminal e dívidas |
| C. Infosimples + Escavador (sem Jusfy) | R$ 100 + Escavador | R$ 100 + Escavador | + criminal e dívidas |

Converter créditos em reais só vale se os créditos do plano não cobrirem o mês. Se cobrirem, B e C custam R$ 100 a mais que A e acrescentam criminal e dívidas.

## O que dá para concluir agora

- **O piso de custo próprio é de R$ 100/mês só na Infosimples**, por causa do consumo mínimo. Somando Serpro, Escavador e Serasa, que não têm preço público, o total pode passar da mensalidade da Jusfy em volumes de 30 a 50 análises. Sem as cotações, não dá para afirmar para que lado a conta pende.
- **Dá para testar sem gastar.** Os R$ 100 grátis da Infosimples permitem ligar a certidão criminal e medir o custo real por consulta durante 30 dias. Para isso, alguém autorizado precisa criar a conta.
- **Cotação gratuita.** Pedir preço a Serpro, Escavador e Serasa não custa nada (hoje só a Serasa faz falta: as outras fontes já estão cobertas). Com os números, `npm run custos precos.json` faz a comparação mês a mês (modelo em `docs/precos.modelo.json`).

## Processos por CPF: alternativas à Jusfy (levantado em 18/12/2026)

Referência: na Jusfy, 1 crédito por consulta (≈ R$ 3,78 no Black, R$ 5,85 no Ultimate, R$ 15,40 no Core). Os preços abaixo vêm das páginas dos próprios fornecedores e não foram testados.

| Fornecedor | Abrangência | Preço por CPF | Mínimo | Teste grátis |
|---|---|---|---|---|
| [BuscaProcessos](https://buscaprocessos.app.br/api-cpf-cnpj) | nacional (TJs, TRTs, TRFs, superiores; lista não publicada) | R$ 2,00 (até 200 processos); R$ 0,25 por tribunal filtrado | recarga mínima de R$ 150, sem mensalidade | R$ 50 |
| [Vigilant/TrackJud](https://trackjud.com.br/en/pricing) | estaduais e federais em parte do país; sem trabalhistas nem superiores | R$ 0,07 a 0,10 por tribunal (até 10 processos) | pacote de R$ 20 | 5 créditos |
| Infosimples (conta que já existe) | um tribunal por chamada: TJRJ eproc, TJSC, TJMG, TJPR, TRF1/2/3/5/6 | ≈ R$ 0,26 por tribunal | o mínimo de R$ 100 já é pago | — |
| [Escavador](https://suporte-api.escavador.com/hc/pt-br/articles/49180507067163) | nacional | ≈ R$ 4,50 (exemplo do próprio suporte) | não informado | — |
| [Judit](https://judit.io/planos-api/) | nacional; no RJ: TJRJ (PJe), TRF2/JFRJ, TRT1, TRE-RJ | R$ 1,50 a 6,00 por busca (ver seção abaixo) | pacote de R$ 5.000 ou R$ 1.000/mês em contrato anual | sim, valor não informado |
| DataJud (CNJ) | nacional, grátis | não busca por CPF | — | — |

## Judit: processos do RJ com autos na íntegra (levantado em 18/12/2026)

Pedido: buscar todos os processos do CPF nos tribunais do RJ e conseguir ler os autos completos. A Judit é a única entre as pesquisadas que declara as duas coisas: cobre TJRJ (PJe, 1ª e 2ª instância), TRF2/JFRJ (eproc), TRT1 (PJe) e TRE-RJ ([cobertura](https://judit.io/cobertura-dos-tribunais/)) e vende "Autos processuais (Anexos)" em PDF. Não exige token de advogado para processo público. Processo em segredo de justiça só com credencial de advogado vinculado ao processo ("Cofre de Credenciais"). Nada foi testado.

**Entrada mínima** ([planos-api](https://judit.io/planos-api/), atualizada em abril/2026): pré-pago a partir de um pacote de **R$ 5.000**; pós-pago ("API Anual") a partir da faixa de **R$ 1.000/mês**. Tem link de teste grátis, mas a página não diz o valor do crédito.

Preços na faixa de entrada (no pacote de R$ 100 mil ou na faixa de R$ 35 mil/mês, caem bastante):

| Serviço | Pré-pago (R$ 5 mil) | Pós-pago (R$ 1 mil/mês) | Unidade, como está escrito |
|---|---|---|---|
| Processos pelo CPF, base da Judit (Data Lake) | R$ 1,50 | R$ 1,50 | "a cada 1.000 processos retornados" |
| Processos pelo CPF, tribunais em tempo real (On Demand) | R$ 6,00 | R$ 6,00 | "a cada 1.000 processos retornados" |
| Só contar os processos (Contador) | R$ 1,00 | R$ 0,50 | por transação |
| Capa e movimentações de um processo (por CNJ) | R$ 1,50 | R$ 0,25 | por transação |
| **Autos processuais (anexos)** | R$ 5,00 | R$ 3,50 | pré: "a cada 1.000 anexos retornados"; pós: "cobrança mensal em caso de monitoramento ativo" |
| Dados cadastrais, Receita em tempo real | R$ 0,50 | R$ 0,20 | por transação |
| Mandado de prisão | R$ 1,50 | R$ 1,00 | por transação |

**Dúvidas em aberto, que mudam a conta** (perguntar por escrito na [proposta](https://produto.judit.io/api) ou conferir na [calculadora](https://judit.io/calculadora-api)):

1. "A cada 1.000 processos retornados": a leitura provável é R$ 1,50 ou R$ 6,00 **por busca de CPF**, cobrando de novo só acima de mil processos. Não está escrito assim.
2. Autos: R$ 5,00 por processo baixado (lote de até mil anexos) ou por documento? No pós-pago a unidade não é explicada.
3. A documentação técnica ([request-document](https://docs.judit.io/requests/request-document)) fala em "cobrança por requisição", o que não bate com a tabela.
4. Quais tribunais do RJ entregam de fato os PDFs. Nenhum fornecedor menciona o sistema antigo do TJRJ (DCP).

**Estimativa**, se as leituras 1 e 2 estiverem certas: cerca de R$ 6 por CPF para achar os processos nos tribunais, mais R$ 5 por processo cujos autos forem baixados. A Jusfy custa de R$ 3,78 a R$ 15,40 por busca e não entrega os autos.

**Conclusão provisória:** ver a seção "Judit × BuscaProcessos" abaixo.

## Judit × BuscaProcessos: autos na íntegra no RJ (levantado em 18/12/2026)

Só documentação pública dos fornecedores; nada testado.

### Como cada um entrega os autos

**Judit** ([consulta](https://docs.judit.io/requests/requests.md), [download](https://docs.judit.io/api-reference/endpoint/attachments/attachment-access.md), [PDF consolidado](https://docs.judit.io/api-reference/endpoint/attachments/attachment-consolidated.md)):
- Consulta por CNJ com `with_attachments: true`: "a Judit fará o download dos arquivos do processo, até 1.000 anexos por requisição". A resposta lista cada peça (exemplo da doc: "Petição (Outras)", pdf).
- Rota de PDF único "com todos os anexos já capturados", em ordem de data. Arquivos no formato do tribunal (PDF, HTML, imagem etc.). Download só até 30 dias depois da consulta.
- Sem credencial: só o que é público. Com o [Cofre de Credenciais](https://docs.judit.io/essentials/cofre-de-credenciais.md) (login/senha do portal ou certificado A1; A3 não), lê o que o advogado vê no portal. "Se o advogado não estiver habilitado no processo, o retorno continuará limitado aos dados públicos." Segredo de justiça só com credencial que tenha acesso.
- A doc **não lista** quais tribunais entregam anexos.

**BuscaProcessos** ([documentos públicos](https://docs.buscaprocessos.app.br/docs/documentos-publicos), [certificados](https://docs.buscaprocessos.app.br/docs/certificados)):
- Documentos públicos por CNJ: lista e baixa arquivos. "A disponibilidade depende do que a fonte publica"; "uma lista vazia (...) não comprova a inexistência de documentos na origem". Tipos de peça, tribunais e preço não publicados (preço só no painel).
- Autos restritos com e-CPF/e-CNPJ **A1** do advogado, **em piloto**: lê "somente os autos a que esse titular tem acesso no portal". R$ 0,35 por pedido de autos e R$ 0,20 por download (tarifa base). OCR fora do piloto.
- "Não acessa segredo de justiça" ([página da API](https://buscaprocessos.app.br/api-cpf-cnpj)).

### Lado a lado

| | Judit | BuscaProcessos |
|---|---|---|
| Sistemas do TJRJ citados | só PJe ([cobertura](https://judit.io/cobertura-dos-tribunais/)) | eproc, PJe (legado) e DCP ([TJRJ](https://buscaprocessos.app.br/consultar-cpf/tjrj)) |
| TRF2/JFRJ, TRT1, TRE-RJ | sim, sim, sim | sim, sim, não informado |
| Busca pelo CPF | R$ 6,00 (tribunais em tempo real) ou R$ 1,50 (base própria) | R$ 2,00 (até 200 processos) |
| Autos públicos | R$ 5,00 pré / R$ 3,50 pós (unidade a confirmar) | preço não público |
| Autos com credencial de advogado | login/senha ou A1; preço à parte não informado | só A1, piloto; R$ 0,35 + R$ 0,20 |
| Entrada | R$ 5.000 pré-pago ou R$ 1.000/mês "Plano Anual (12 meses)" | R$ 50 grátis; recarga mínima de R$ 150 |
| Validade do crédito | não informada | não informada |

**Divergência a esclarecer:** a Judit lista o TJRJ só no PJe, mas, segundo o BuscaProcessos, o TJRJ hoje funciona "majoritariamente no sistema eproc", com o PJe como acervo legado. Se for assim, a Judit pode não alcançar boa parte dos processos atuais do TJRJ.

**Decisão jurídica pendente:** nos dois fornecedores, os autos completos passam pela credencial de um advogado. Cabe ao jurídico decidir se esse acesso pode ser usado para ler processos de terceiros numa análise de crédito.

### Condições comerciais da Judit: o que se sabe

- Validade do crédito pré-pago, fidelidade, multa e mínimo cobrado: **não publicados**. Os [Termos de Uso](https://judit.io/termos-de-uso/) (16/09/2026, seção 4) remetem "créditos, franquias, pagamentos mínimos, (...) vigência, renovação, cancelamento, multas" à proposta ou contrato.
- A [calculadora](https://judit.io/calculadora-api) chama o pós-pago de "Plano Anual (12 meses)". Teste: "API Key de desenvolvimento (gratuita e limitada)" ([FAQ](https://docs.judit.io/resource/faq)); limite não informado.
- **Terceiros** (todos com interesse comercial; nenhum relato de cliente encontrado em Reclame Aqui, Reddit ou LinkedIn):
  - TrackJud, que vende a Vigilant, concorrente ([1](https://trackjud.com.br/en/blog/vigilant-vs-judit-vs-escavador), [2](https://trackjud.com.br/en/blog/best-brazilian-court-data-apis), out/2026): "R$ 1,000 monthly floor", "No free tier". Este último contradiz o link de teste grátis da Judit.
  - [ENWP](https://enwp.com.br/blog/alternativa-judit), que vende uma API própria (set/2026): "Compromisso anual no pós-pago (...) um contrato anual pode pesar".
  - [Planilha no Scribd](https://pt.scribd.com/document/897318805/JUDIT-Tabela-de-prec-os-2025-xlsx-Planilhas-Google), "Contrato de Serviços da API Judit", tabela de 2025 enviada por um usuário. Só o resumo automático carrega: "contrato mínimo (...) com planos mensais variando de R$1k a R$35k".
- **Leitura prudente até a proposta:** contar com R$ 1.000/mês por 12 meses (≈ R$ 12 mil de compromisso).

### Perguntas para a proposta da Judit ([formulário](https://produto.judit.io/api))

1. O crédito pré-pago tem validade?
2. O plano anual cobra a faixa de R$ 1.000 mesmo com uso menor? Tem multa de cancelamento?
3. Os R$ 6,00 da busca e os R$ 5,00 dos autos são por CPF e por processo, ou por item?
4. Cobrem o eproc do TJRJ? Entregam anexos de quais tribunais do RJ?

### Recomendação

Começar pelo **BuscaProcessos**. A entrada é muito mais barata, a página cita os três sistemas do TJRJ e os R$ 50 grátis permitem testar sem gasto, com um CPF autorizado, se os documentos do TJRJ eproc vêm de fato. A Judit fica como opção se o volume justificar ~R$ 1.000/mês e se ela confirmar o eproc do TJRJ.

## Jusbrasil Soluções, ex-Digesto (levantado em 18/12/2026)

Os sites da Jusbrasil (solucoes.jusbrasil.com.br, jusbrasil.com.br/planos e a página no Reclame Aqui) recusaram leitura automática (HTTP 403). O que segue vem de resultados de busca e de terceiros, sem leitura direta da documentação.

- **API** ([conteudo.jusbrasil.com.br/api](https://conteudo.jusbrasil.com.br/api)): consulta por CPF, CNPJ, nome ou número do processo. Um agregador cita módulos de consulta, monitoramento, distribuição, **autos**, diários oficiais e background check. Cobertura do RJ, credencial de advogado e segredo de justiça: não informados.
- **Preço da API: não público.** A página de [Background Check](https://conteudo.jusbrasil.com.br/lp-uso-profissional) diz que o plano com API tem preço sob consulta. Terceiros: [ENWP](https://enwp.com.br/blog/jusbrasil-api) diz "a partir de R$ 1.000/mês + cobrança por chamada"; [TrackJud](https://trackjud.com.br/en/blog/best-brazilian-court-data-apis) diz "Contact sales only (enterprise)".
- **Plataforma web, sem API** ([planos](https://solucoes.jusbrasil.com.br/planos-e-precos)): Starter R$ 624,90/mês e Standard R$ 1.979,90/mês. Consulta processual avulsa no app: R$ 12,90.
- Validade de créditos, fidelidade e teste grátis: não informados.

Conclusão: para a API, a Jusbrasil fica na mesma faixa de entrada da Judit (≈ R$ 1.000/mês, segundo terceiros), mas sem nenhum preço unitário publicado. Só entra na comparação com uma proposta formal.
