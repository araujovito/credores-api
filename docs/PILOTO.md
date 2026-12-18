# Roteiro do piloto (etapa 4)

Só começar depois de aprovados os pontos de `JURIDICO.md` e com credenciais de fornecedor em ambiente de testes.

## 1. Amostra
- Escolher titulares que **autorizaram por escrito** e também passarão pela Jusfy. Sugestão: 10 a 20 casos, misturando quem tem e quem não tem dívidas ou processos.
- Registrar cada termo em `POST /v1/autorizacoes`, com `nascimento` (exigido pelo Serpro).

## 2. Execução
- Rodar `POST /v1/analises` para cada caso, com `idOperacao` vindo do sistema de origem.
- Rodar a mesma pessoa na Jusfy no mesmo dia, para as fontes não mudarem entre uma consulta e outra.

## 3. Conferência (revisão humana)
- Uma pessoa diferente de quem executou compara cada análise com o relatório da Jusfy e registra `POST /v1/analises/{id}/revisao`:
  - `conferida`: os resultados batem;
  - `contestada`: há divergência. A nota diz qual fonte divergiu e como, por exemplo "Jusfy tem 2 processos a mais", "total de negativações difere em R$ 300" ou "homônimo".

## 4. Medidas
`GET /v1/metricas?desde=<início do piloto>` responde:

| Pergunta | Onde |
|---|---|
| Custo por relatório completo | `custo_informado_centavos` (Escavador) + preço contratado por chamada (Serpro, Serasa) ÷ análises concluídas. Para projetar 30 e 50 análises por mês contra a Jusfy, use `npm run custos`. |
| Divergências | `analises` com `revisao = contestada` ÷ total revisado; o motivo está nas notas. |
| Disponibilidade das fontes | `chamadasFornecedor` com `situacao = falha`, agrupadas por `codigo_erro`. |
| Tempo | `media_ms` e `maximo_ms` por fonte. Se o máximo encostar em `TEMPO_LIMITE_MS`, rever o limite. |

## 5. Testes de operação
- **Indisponibilidade:** apontar uma fonte para uma URL que não responde e confirmar `tempo_esgotado` sem afetar as outras.
- **Duplicação:** repetir a mesma chamada com o mesmo `idOperacao` e confirmar que a contagem de chamadas em `/v1/metricas` não sobe.
- **Exclusão:** usar `POST /v1/titulares/eliminacao` num caso do piloto e confirmar 404 nas rotas da análise e dos documentos.
- **Permissões:** conferir, no sistema de origem, quem consegue chamar eliminação, revisão e auditoria.

## 6. Liberação
Liberar só depois da revisão jurídica e técnica dos números acima. O sistema não toma decisão automática sobre pessoas: toda análise depende da revisão humana.
