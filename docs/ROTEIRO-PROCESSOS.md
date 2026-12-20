# Roteiro: busca de processos própria (foco RJ)

Levantado em 20/12/2026. Objetivo: montar por conta própria o que fornecedores como a Judit vendem — achar os processos de um CPF nos tribunais com atuação no RJ (TJRJ, TRF2/JFRJ, TRT1, TRE-RJ), acompanhar os andamentos e, se o jurídico aprovar, ler os autos —, usando fontes oficiais e gratuitas onde existirem e pagando só onde não houver alternativa.

O que está marcado **[verificado]** foi conferido na fonte oficial ou numa chamada real nesta data. **[não verificado]** ainda depende de confirmação.

---

## 1. As três partes do problema

| Parte | Pergunta | Dificuldade |
|---|---|---|
| **Descoberta** | Quais processos existem em nome deste CPF? | A mais difícil: as fontes oficiais gratuitas não buscam por CPF. |
| **Acompanhamento** | O que aconteceu em cada processo (classe, vara, andamentos)? | Resolvida pelo DataJud (gratuito). |
| **Autos** | O que está escrito nas peças (petições, decisões)? | Depende de credencial e de decisão jurídica. |

---

## 2. Fontes disponíveis

| Fonte | O que dá | Busca por | Custo | Limites e riscos |
|---|---|---|---|---|
| **DataJud** (CNJ) — em uso | Capa, assuntos, órgão, andamentos | Número do processo | Grátis | Sem partes. 17–47 s por consulta, 429/504 intermitentes **[verificado]**. |
| **DJEN** (CNJ), API de comunicações | Intimações, citações, editais: número do processo, tribunal, classe, texto, nome e polo dos destinatários, advogados | **Nome da parte**, nome/OAB de advogado, número do processo, tribunal, datas | Grátis | Sem CPF na resposta (só nome e polo) → homônimos. 20 requisições por janela, por IP; usar vários IPs é "uso abusivo" e pode bloquear. Até 10 mil resultados por pesquisa. Só processos que tiveram publicação desde a adesão de cada tribunal **[verificado: TJRJ, TRF2 e TRT1 publicaram em 18/12/2026, TRE-RJ em 02/12/2026]**. Data de adesão de cada tribunal **[não verificado]**. |
| **DJEN**, cadernos diários | Arquivo compactado com todas as comunicações do dia, por tribunal | — (baixa tudo) | Grátis | Base para um índice próprio. Volume e retenção a dimensionar. |
| **Infosimples** (conta existente) | TJRJ eproc por CPF (lista de processos), TRF2 eproc por CPF (lista), TRT1 CEAT (só "tem ou não tem") | CPF | ≈ R$ 0,26 cada | Não cobre TJRJ no PJe nem o sistema antigo (DCP) por CPF; TRT1 sem lista **[verificado em 20/12/2026, consultas reais]**. |
| **Consulta pública** dos tribunais (eproc, PJe, DCP) | Igual ao site do tribunal | Varia | Grátis | Exigiria robô por sistema; vários têm captcha. **Burlar captcha está fora** (viola os termos). Quebra a cada mudança de tela. |
| **MNI** (webservice do PJe) | Processo e documentos | Número do processo | Grátis | Quem pode se credenciar no TJRJ/TRT1/TRF2 **[não verificado]**; as páginas oficiais recusaram leitura automática. |
| **BuscaProcessos / Judit** | Descoberta por CPF nacional, documentos | CPF | R$ 2,00 / R$ 1,50–6,00 por CPF | Ver `docs/CUSTOS.md`. |

---

## 3. Regras que limitam o desenho

**Resolução CNJ 121/2010** (texto consultado em [atos.cnj.jus.br/atos/detalhar/92](https://atos.cnj.jus.br/atos/detalhar/92), com redação da Res. 143/2011 e alterações até a Res. 700/2026) **[verificado]**:

- **Art. 2º** — são de livre acesso: número, classe e assuntos; **nome das partes e advogados**; movimentação; inteiro teor de decisões, sentenças, votos e acórdãos.
- **Art. 4º, caput** — a consulta pública deve permitir localizar processos por número, nome das partes, CPF/CNPJ das partes, nome e OAB dos advogados.
- **Art. 4º, § 1º, I** — **processos criminais** após absolvição, extinção da punibilidade ou cumprimento da pena: só pelo número.
- **Art. 4º, § 1º, II** — **Justiça do Trabalho: só por número do processo, nome do advogado e OAB.** Não por nome ou CPF da parte.
- **Art. 3º, caput** — **partes cadastradas** e advogados habilitados nos autos acessam todo o conteúdo.
- **Art. 3º, § 1º** — advogado **não vinculado** ao processo acessa os documentos "desde que demonstrado interesse, para fins, apenas, de registro", e o acesso é registrado (§ 2º).

Consequências para o roteiro:

1. **TRT1 fica fora da busca por nome.** O DJEN tecnicamente devolve comunicações do TRT1 pelo nome da parte, mas usar isso para levantar ações trabalhistas de uma pessoa contraria o art. 4º, § 1º, II. Para a Justiça do Trabalho, o caminho oficial é a **certidão (CEAT)**, que já está em uso. *Decisão do jurídico.*
2. **Processos criminais encerrados** (absolvição, extinção, pena cumprida) não devem entrar na análise, mesmo que apareçam no DJEN ou no DataJud. O consolidador precisa filtrar por classe e situação. *Decisão do jurídico sobre o critério.*
3. **Autos por credencial de advogado não vinculado** têm finalidade restrita ("apenas de registro"). Uma análise de crédito dificilmente se enquadra. *Decisão do jurídico.* Alternativa que a resolução prevê: **a própria parte** acessa tudo — o titular, que já autoriza a análise, pode fornecer as peças.
4. **LGPD**: dado público não libera qualquer uso. A finalidade (análise de crédito com autorização) e a retenção (`RETENCAO_ANALISE_DIAS`) já estão no projeto; um índice próprio (Fase 4) exige base legal e retenção próprias, porque guardaria dados de quem **não** autorizou nada.

---

## 4. Fases

Cada fase entrega algo utilizável sozinho. Esforço em dias de trabalho com Claude, incluindo testes e documentação.

### Fase 0 — Acompanhamento pelo DataJud ✅ (20/12/2026, commit `5d5e902`)

`GET /v1/processos/{numero}`: capa e andamentos de qualquer tribunal menos o STF.

### Fase 1 — Descoberta por CPF com o que já é pago (≈ 1 dia)

Adaptador `infosimples-processos-rj` para a fonte `judicial`, no contrato que já existe (`src/fornecedores/contrato.js`):

- Em paralelo: **TJRJ eproc** e **TRF2 eproc** por CPF (listas de processos) e **TRT1 CEAT** (tem ou não tem). Custo ≈ **R$ 0,78 por análise**.
- `identificadoPor: 'cpf'` (a busca foi pelo documento), `completo: false` com a lista do que **não** foi coberto (TJRJ PJe/DCP, TRE-RJ, outros estados).
- Para cada processo encontrado, completar com o DataJud (classe, vara, último andamento).

**Aceite:** análise real de um CPF autorizado com processo conhecido no TJRJ eproc encontra o processo e mostra os andamentos.
**Depende de:** um CPF de teste **com processo**, com autorização (os dois testados em 20/12 não têm).

### Fase 2 — DJEN por nome, para fechar lacunas (≈ 1–2 dias)

Cobre o que a Infosimples não alcança: TJRJ no PJe e no sistema antigo, TRE-RJ, e reforça TRF2.

- Busca `nomeParte` + `siglaTribunal` (TJRJ, TRF2, TRE-RJ), período configurável, 100 por página, respeitando `x-ratelimit-remaining` e esperando 1 minuto após 429.
- **Sem TRT1** (art. 4º, § 1º, II) e **sem criminais encerrados** (art. 4º, § 1º, I), salvo decisão diferente do jurídico.
- Resultado marcado `identificadoPor: 'nome'`: o consolidador já trata homônimos e manda para revisão humana. Processos que também vieram pelo CPF (Fase 1) sobem de confiança.
- Só acha processos **com publicação** no DJEN; processos parados sem intimação recente não aparecem. A resposta diz isso.

**Aceite:** para um titular com processo conhecido no TJRJ PJe, a busca acha o número; para um nome comum, o resultado vai para revisão com a observação de homônimo.

### Fase 3 — Monitoramento (≈ 1 dia)

Depois da análise, acompanhar processos e novas publicações de titulares com autorização vigente:

- DataJud periódico para os processos conhecidos; DJEN por nome para novas comunicações.
- Para quando a autorização vence ou é revogada (regra que já existe).

**Depende de:** o sistema de origem querer receber avisos (webhook ou consulta periódica).

### Fase 4 — Base própria a partir dos cadernos do DJEN (≈ 1–2 semanas + operação) — *opcional*

É o que mais se aproxima da Judit: baixar diariamente os cadernos de TJRJ, TRF2 e TRE-RJ e indexar localmente, para buscar sem depender do limite de requisições e guardar histórico.

- **Só faz sentido com volume** bem acima de 30–50 análises/mês.
- Guarda dados de pessoas que não autorizaram nada: exige parecer de LGPD (base legal, retenção, segurança) **antes** de começar.
- Operação contínua: espaço em disco, falhas de download, reprocessamento.

### Fase 5 — Autos (esforço a definir) — *depende do jurídico*

Opções, da menos para a mais arriscada juridicamente:

1. **Peças fornecidas pelo titular** (parte cadastrada acessa tudo, art. 3º): campo no fluxo para anexar documentos que ele mesmo baixa. Sem integração.
2. **Fornecedor** (BuscaProcessos documentos públicos; Judit anexos): pago por processo.
3. **Credencial da advogada** (MNI ou eproc com certificado): esbarra no art. 3º, § 1º ("apenas de registro") para processos em que ela não atua.

### Fase 6 — Validação de cobertura (≈ ½ dia + custo do teste)

Com 3 a 5 CPFs autorizados **com processos conhecidos** no RJ: comparar o que a busca própria (Fases 1–2) acha com o BuscaProcessos (R$ 50 grátis). Mede o que falta antes de decidir se compra a descoberta ou mantém a própria.

---

## 5. O que não será feito

- Burlar captcha ou outra proteção dos sites dos tribunais.
- Usar vários IPs para contornar limite de requisições (o DJEN chama isso de uso abusivo).
- Buscar ações trabalhistas pelo nome ou CPF da parte.
- Consultar qualquer CPF sem autorização registrada do titular.

## 6. Decisões pendentes

| Decisão | Quem | Afeta |
|---|---|---|
| Confirmar a leitura da Res. 121 sobre TRT1 e criminais encerrados | Jurídico | Fases 1 e 2 |
| Autos: peças do titular, fornecedor ou credencial de advogado | Jurídico | Fase 5 |
| Base própria (Fase 4): sim ou não, com parecer de LGPD | Jurídico + volume real | Fase 4 |
| CPF de teste com processo conhecido no RJ, com autorização | Vitor | Fases 1, 2 e 6 |

## 7. Custo por análise, por combinação

| Combinação | Cobre | Custo por análise |
|---|---|---|
| Fase 1 (Infosimples + DataJud) | TJRJ eproc, TRF2 eproc, TRT1 (sim/não) | ≈ R$ 0,78 |
| Fases 1 + 2 (+ DJEN) | + TJRJ PJe/DCP e TRE-RJ, por nome, se houve publicação | ≈ R$ 0,78 |
| BuscaProcessos | nacional, por CPF | R$ 2,00 |
| Judit (busca em tempo real) | nacional, por CPF | R$ 6,00 (entrada de R$ 1 mil/mês ou R$ 5 mil) |

A franquia mínima da Infosimples (R$ 100/mês de consumo, compartilhada com cadastro, criminal e dívidas) continua valendo.
