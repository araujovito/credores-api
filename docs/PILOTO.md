# Roteiro do piloto (etapa 4)

Os pontos de `JURIDICO.md` foram aprovados em bloco em 20/12/2026 e as fontes já rodam com dado real pela Infosimples e pelas bases públicas (ver `FORNECEDORES.md`). O piloto serve para comparar o resultado com um serviço pago e medir custo, falhas e tempo.

## 1. Amostra
- Escolher titulares que **autorizaram por escrito** e também passarão pela Jusfy. Sugestão: 10 a 20 casos, misturando quem tem e quem não tem dívidas ou processos.
- Registrar cada termo em `POST /v1/autorizacoes`, com `nascimento`, nome da mãe e UF de nascimento (a certidão criminal da PF usa esses dados) e, se o titular informar, os processos declarados.

## 2. Execução
- Rodar `POST /v1/analises` para cada caso, com `idOperacao` vindo do sistema de origem.
- Rodar a mesma pessoa na Jusfy no mesmo dia, para as fontes não mudarem entre uma consulta e outra.
- Esperar os andamentos terminarem (`andamentos.situacao` em `concluido`; o que falha é repetido sozinho) antes de comparar: o resumo, o desfecho estimado e a conferência de identidade de cada processo dependem deles.

## 3. Conferência (revisão humana)
- Uma pessoa diferente de quem executou compara cada análise com o relatório da Jusfy e registra `POST /v1/analises/{id}/revisao`:
  - `conferida`: os resultados batem;
  - `contestada`: há divergência. A nota diz qual fonte divergiu e como, por exemplo "Jusfy tem 2 processos a mais", "total de negativações difere em R$ 300" ou "homônimo".
- Processos achados só pelo nome passam antes pela conferência de identidade (`POST /v1/analises/{id}/identidade`): confirmar os que são do titular e descartar os de homônimo.
- Conferir o **desfecho estimado** de cada processo contra a decisão: é a parte mais sujeita a erro, e a divergência deve ir para a nota com o tipo esperado.

## 4. Medidas
`GET /v1/metricas?desde=<início do piloto>` responde:

| Pergunta | Onde |
|---|---|
| Custo por relatório completo | `custo_informado_centavos` (a Infosimples informa o preço de cada chamada; DJEN, DataJud e TCU são gratuitos) ÷ análises concluídas. A negativação, se entrar pelo contrato da Serasa, soma o preço contratado por consulta. Para projetar 30 e 50 análises por mês contra a Jusfy, use `npm run custos`. |
| Divergências | `analises` com `revisao = contestada` ÷ total revisado; o motivo está nas notas. |
| Disponibilidade das fontes | `chamadasFornecedor` com `situacao = falha`, agrupadas por `codigo_erro`. |
| Tempo | `media_ms` e `maximo_ms` por fonte. Se o máximo encostar no limite da fonte (`TEMPO_LIMITE_MS_<FONTE>`, 90 s nos módulos pagos), rever o limite. |
| Cobertura dos processos | `resumo.judicial.cobertura` de cada análise: o que cada busca achou e o que falhou; comparar a lista com a do serviço pago e anotar o que só um dos dois trouxe. |

## 5. Testes de operação
- **Indisponibilidade:** apontar uma fonte para uma URL que não responde e confirmar `tempo_esgotado` sem afetar as outras.
- **Duplicação:** repetir a mesma chamada com o mesmo `idOperacao` e confirmar que a contagem de chamadas em `/v1/metricas` não sobe.
- **Exclusão:** usar `POST /v1/titulares/eliminacao` num caso do piloto e confirmar 404 nas rotas da análise e dos documentos.
- **Permissões:** conferir, no sistema de origem, quem consegue chamar eliminação, revisão e auditoria.

## 6. Liberação
Liberar só depois da revisão jurídica e técnica dos números acima. O sistema não toma decisão automática sobre pessoas: toda análise depende da revisão humana.
