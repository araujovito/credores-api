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

| Fornecedor | Fonte | O que é público |
|---|---|---|
| Infosimples ([preços](https://infosimples.com/consultas/precos/)) | criminal (certidão PF) e, possivelmente, outras | Sem adesão. **R$ 100 de crédito grátis por 30 dias.** Pré-pago (PIX ou boleto). Consumo mínimo de R$ 100/mês, compartilhado entre todos os serviços, que não é cobrado além do consumo. Faixa inicial de cerca de R$ 0,22 por consulta (1 a 500), e algumas APIs têm adicional de R$ 0,04. O preço específico da certidão PF não é publicado. |
| Serpro Consulta CPF | cadastro | Preço não público: a loja recusou acesso automático. |
| Escavador API v2 | judicial | Preço só no painel, para quem tem conta. A API informa o custo real de cada chamada (`Creditos-Utilizados`), e esta API registra esse valor nas métricas. |
| Serasa | financeiro | Preço só pelo comercial. |

## Custo real medido (18/12/2026, Infosimples)

Uma análise completa com cadastro (Receita/CPF), certidão criminal (PF) e dívidas (PGFN + CNDT) custou **R$ 1,10** e levou 19 s:

| Fonte | Custo por consulta |
|---|---|
| cadastro (Receita/CPF) | R$ 0,26 |
| criminal (PF) | R$ 0,26 |
| dívidas (PGFN R$ 0,32 + CNDT R$ 0,26) | R$ 0,58 |

Em volume: 30 análises custam cerca de R$ 33 e 50 análises, cerca de R$ 55. Como a **franquia mínima da Infosimples é R$ 100/mês** (consumo, não taxa), até cerca de 90 análises por mês o custo efetivo fica em R$ 100. Ainda faltam processos (Escavador, preço não público) e negativações (Serasa; não existe na Infosimples).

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
- **Cotação gratuita.** Pedir preço a Serpro, Escavador e Serasa não custa nada. Com os números, `npm run custos precos.json` faz a comparação mês a mês (modelo em `docs/precos.modelo.json`).

## Processos por CPF: alternativas à Jusfy (levantado em 18/12/2026)

Referência: na Jusfy, 1 crédito por consulta (≈ R$ 3,78 no Black, R$ 5,85 no Ultimate, R$ 15,40 no Core). Os preços abaixo vêm das páginas dos próprios fornecedores e não foram testados.

| Fornecedor | Abrangência | Preço por CPF | Mínimo | Teste grátis |
|---|---|---|---|---|
| [BuscaProcessos](https://buscaprocessos.app.br/api-cpf-cnpj) | nacional (TJs, TRTs, TRFs, superiores; lista não publicada) | R$ 2,00 (até 200 processos); R$ 0,25 por tribunal filtrado | recarga mínima de R$ 150, sem mensalidade | R$ 50 |
| [Vigilant/TrackJud](https://trackjud.com.br/en/pricing) | estaduais e federais em parte do país; sem trabalhistas nem superiores | R$ 0,07 a 0,10 por tribunal (até 10 processos) | pacote de R$ 20 | 5 créditos |
| Infosimples (conta que já existe) | um tribunal por chamada: TJRJ eproc, TJSC, TJMG, TJPR, TRF1/2/3/5/6 | ≈ R$ 0,26 por tribunal | o mínimo de R$ 100 já é pago | — |
| [Escavador](https://suporte-api.escavador.com/hc/pt-br/articles/49180507067163) | nacional | ≈ R$ 4,50 (exemplo do próprio suporte) | não informado | — |
| JUDIT | nacional | R$ 0,07 a 6,00 | R$ 1.000/mês | não |
| DataJud (CNJ) | nacional, grátis | não busca por CPF | — | — |
