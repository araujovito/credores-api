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

1. **TRT1 fica fora da busca por nome.** O DJEN tecnicamente devolve comunicações do TRT1 pelo nome da parte, mas usar isso para levantar ações trabalhistas de uma pessoa contraria o art. 4º, § 1º, II. Para a Justiça do Trabalho, o caminho oficial é a **certidão (CEAT)**, que já está em uso. *Decisão do jurídico.* **[Plano original: substituído em 20/12/2026; o TRT1 entra na busca pelo nome quando configurado. Ver JURIDICO item 15.]**
2. **Processos criminais encerrados** (absolvição, extinção, pena cumprida) não devem entrar na análise, mesmo que apareçam no DJEN ou no DataJud. O consolidador precisa filtrar por classe e situação. *Decisão do jurídico sobre o critério.*
3. **Autos por credencial de advogado não vinculado** têm finalidade restrita ("apenas de registro"). Uma análise de crédito dificilmente se enquadra. *Decisão do jurídico.* Alternativa que a resolução prevê: **a própria parte** acessa tudo — o titular, que já autoriza a análise, pode fornecer as peças.
4. **LGPD**: dado público não libera qualquer uso. A finalidade (análise de crédito com autorização) e a retenção (`RETENCAO_ANALISE_DIAS`) já estão no projeto; um índice próprio (Fase 4) exige base legal e retenção próprias, porque guardaria dados de quem **não** autorizou nada.

---

## 4. Fases

Cada fase entrega algo utilizável sozinho. Esforço em dias de trabalho com Claude, incluindo testes e documentação.

### Fase 0 — Acompanhamento pelo DataJud ✅ (20/12/2026, commit `5d5e902`)

`GET /v1/processos/{numero}`: capa e andamentos de qualquer tribunal menos o STF.

### Fases 1 a 3 ✅ (20/12/2026) — módulo `processos-rj` e monitoramento

Feito: fonte `judicial` com `FONTE_JUDICIAL=processos-rj` (Infosimples por CPF + DJEN pelo nome, em paralelo, falha parcial sem derrubar o resto) e monitoramento pelo DataJud (`/v1/monitoramento`, ver docs/API.md § 7). Diferenças em relação ao plano abaixo:

- **DataJud roda depois da análise, em segundo plano** (até `ANDAMENTOS_MAX_POR_ANALISE` processos), sem segurar a resposta: cada processo leva de 17 a 47 s. Também há `GET /v1/processos/{numero}` e o monitoramento.
- **Monitoramento pelo DataJud e, com `PUBLICACOES_DJEN`, pelo diário, sempre pelo número do processo.** Não há busca periódica por nome (gastaria o limite de 20 requisições e repetiria a conferência de homônimos).
- **TRF2 fica só pelo CPF** (eproc cobre a Justiça Federal do RJ); o DJEN pode incluí-lo por configuração.
- **Criminais encerrados (art. 4º, § 1º, I):** o DJEN não diz se o processo criminal terminou; a separação fica com a revisão humana. Ponto para o jurídico.
- **TRT1 pelo nome liberado (20/12/2026):** a recusa no código foi retirada por decisão dos responsáveis; o TRT1 entra na busca pelo nome quando listado em `PROCESSOS_RJ_DJEN`. O que este roteiro diz abaixo sobre "sem TRT1" reflete o plano original. Ver docs/JURIDICO.md, item 15.
- **Depois da revisão de 20/12/2026:** a análise ganhou a situação de cada processo (ativo ou encerrado) pelo DataJud em segundo plano, a busca pelo nome passou a usar também o nome da Receita, e 33 defeitos apontados por revisão de código e de segurança foram corrigidos (ver histórico de commits).
- **Falha do TRF2 por CPF (20/12/2026):** num teste real, a Infosimples não achou um processo federal encerrado que o DJEN achou pelo nome. Detalhes e hipóteses em docs/FORNECEDORES.md ("Falha conhecida"). O mesmo teste confirmou a lacuna prevista do TJRJ: os dois processos do PJe só vieram pelo DJEN, e um processo antigo, citado pelo titular, não veio por nenhum dos meios. A busca própria não substitui uma base histórica.
- **Ainda não visto com dado real:** uma resposta da Infosimples **com** processos. O aceite da Fase 1 continua dependendo de um CPF autorizado com processo conhecido.

### Fase 1 — Descoberta por CPF com o que já é pago (≈ 1 dia)

Adaptador `processos-rj` (no plano, `infosimples-processos-rj`) para a fonte `judicial`, no contrato que já existe (`src/fornecedores/contrato.js`):

- Em paralelo: **TJRJ eproc** e **TRF2 eproc** por CPF (listas de processos) e **TRT1 CEAT** (tem ou não tem). Custo ≈ **R$ 0,78 por análise**.
- `identificadoPor: 'cpf'` (a busca foi pelo documento), `completo: false` com a lista do que **não** foi coberto (TJRJ PJe/DCP, TRE-RJ, outros estados).
- Para cada processo encontrado, completar com o DataJud (classe, vara, último andamento).

**Aceite:** análise real de um CPF autorizado com processo conhecido no TJRJ eproc encontra o processo e mostra os andamentos.
**Depende de:** um CPF de teste **com processo**, com autorização (os dois testados em 20/12 não têm).

### Fase 2 — DJEN por nome, para fechar lacunas (≈ 1–2 dias)

Cobre o que a Infosimples não alcança: TJRJ no PJe e no sistema antigo, TRE-RJ, e reforça TRF2.

- Busca `nomeParte` + `siglaTribunal` (TJRJ, TRF2, TRE-RJ), período configurável, 100 por página, sem nova tentativa automática depois de 429 (a parte sai como falha e pode ser repetida).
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

**Feito em 20/12/2026, parcial e sem depender de credencial:** `PUBLICACOES_DJEN=ativado` guarda as partes e o texto das últimas intimações publicadas de cada processo (despachos, decisões, sentenças), pelo número, inclusive do TRT1 quando o número é conhecido. Conferido com dado real: mostrou acordo homologado, execução extinta e pedido julgado improcedente em três processos. Não substitui os autos: petições, provas e documentos continuam dependendo das opções abaixo.

Opções, da menos para a mais arriscada juridicamente:

1. **Peças fornecidas pelo titular** (parte cadastrada acessa tudo, art. 3º): campo no fluxo para anexar documentos que ele mesmo baixa. Sem integração.
2. **Fornecedor** (BuscaProcessos documentos públicos; Judit anexos): pago por processo.
3. **Credencial da advogada** (MNI ou eproc com certificado): esbarra no art. 3º, § 1º ("apenas de registro") para processos em que ela não atua.

### Fase 6 — Validação de cobertura (≈ ½ dia + custo do teste)

Com 3 a 5 CPFs autorizados **com processos conhecidos** no RJ: comparar o que a busca própria (Fases 1–2) acha com o BuscaProcessos (R$ 50 grátis). Mede o que falta antes de decidir se compra a descoberta ou mantém a própria.

---

## 4a. Dimensionamento: espaço e processamento (medido em 20/12/2026)

### Fases 1 a 3 (consulta sob demanda)

Quase nada. Cada análise guarda o resultado já cifrado no banco que existe: a lista de processos e, por processo, a capa e os andamentos do DataJud (≈ 7 KB por processo com 65 andamentos). Com 50 análises/mês, 3 processos cada e retenção de 30 dias, são **menos de 2 MB** no banco.

O custo é **tempo de espera**, não processador:

| Etapa | Tempo por análise | Observação |
|---|---|---|
| Infosimples (TJRJ, TRF2, TRT1 em paralelo) | 15–40 s | medido em 20/12 |
| DataJud, por processo encontrado | 17–47 s | medido; um de cada vez, por causa do limite |
| DJEN por nome (3 tribunais) | < 1 s cada | limite de 20 requisições por janela, por IP |

Monitoramento (Fase 3): 150 processos consultados no DataJud uma vez por dia dariam ≈ 1–2 h de chamadas em série por dia, quase todo o tempo esperando a resposta. Semanal é suficiente para análise de crédito e reduz isso a 1/7. A duração da janela de limite do DJEN não está documentada **[não verificado]**.

### Fase 4 (base própria a partir dos cadernos do DJEN)

Medido com os cadernos reais de 18/12/2026 (TJRJ e TRF2 baixados, descompactados e indexados em SQLite, o mesmo banco do projeto) e com os totais de mais 4 dias úteis (17/03, 09/06, 15/09 e 10/11). O TRE-RJ publicou zero em todos os dias da amostra e não pesa.

**Volume por dia útil (média dos 5 dias):**

| Tribunal | Publicações | Caderno compactado | Descompactado (JSON) |
|---|---|---|---|
| TJRJ | 50.184 (de 25 mil a 64 mil) | 31,1 MB | ≈ 200 MB |
| TRF2 | 13.766 | 10,6 MB | ≈ 85 MB |
| TRT1 (só se o jurídico liberar) | 22.285 | 13,4 MB | — |

**Dois formatos de base:**

- **A — enxuta:** número do processo, tribunal, classe, tipo, órgão, data, nome e polo das partes. Basta para achar processos pelo nome. ≈ 350 bytes por publicação.
- **B — completa:** A + o texto da publicação, com busca textual (FTS5). ≈ 2,3 a 3,5 KB por publicação.

**Espaço, com 240 dias úteis por ano:**

| Escopo | Base A | Base B | Cadernos originais (se arquivados) |
|---|---|---|---|
| TJRJ + TRF2, 1 ano | **5,2 GB** | **40 GB** | 10 GB |
| TJRJ + TRF2, 5 anos | 26 GB | 198 GB | 50 GB |
| + TRT1, 1 ano | 7,0 GB | 55 GB | 13 GB |
| + TRT1, 5 anos | 35 GB | 276 GB | 66 GB |

Esses números são **teto**: o mesmo processo aparece em vários dias, e uma base A que guarde só o par processo–parte (sem repetir a cada publicação) fica menor. Quanto menor não foi medido: precisa de vários dias seguidos.

**Processamento por dia (TJRJ + TRF2), medido numa máquina comum:**

| Etapa | Tempo |
|---|---|
| Baixar os 2 cadernos | ≈ 16 s (≈ 42 MB) |
| Indexar na base A | ≈ 5 s |
| Indexar na base B | ≈ 18 s |
| Buscar processos por nome exato | ≈ 2 ms |

Menos de 1 minuto por dia. Uma carga retroativa de 1 ano seriam ≈ 240 downloads (≈ 10 GB) e ≈ 2 h de processamento.

**Todo o histórico disponível, RJ e Brasil** (medido em 20/12/2026):

*DJEN, desde a adesão de cada tribunal.* O DJEN é recente: no RJ, TRT1 publica desde meados de 2024, TJRJ desde o fim de 2024 e TRF2, com volume pleno, desde junho de 2025 (sondagem trimestral dos cadernos). O Brasil publicou 1.183.945 comunicações (992 MB compactados) em 10/11/2026, somando os 93 tribunais; um dia só, com variação provável de ±30%.

| Escopo | Publicações | Base A | Base B | Cadernos |
|---|---|---|---|---|
| RJ (TJRJ + TRF2), tudo desde a adesão | 30 mi | 10 GB | 76 GB | 19 GB |
| + TRT1 | +13 mi | +4 GB | +37 GB | +8 GB |
| Brasil, por ano | 284 mi | 93 GB | 0,8 TB | 238 GB |
| Brasil, ~2 anos (teto) | 568 mi | 187 GB | 1,7 TB | 476 GB |

Processamento Brasil: ≈ 6 min/dia para baixar e 1,5 (A) a 5,5 min (B) para indexar; carga retroativa de 2 anos ≈ 4 dias contínuos. A base B do Brasil (busca textual em 1,7 TB) já pede servidor dedicado e motor de busca próprio, não SQLite (estimativa, não medido nessa escala).

*DataJud, todos os processos (sem as partes).* Contagem de registros por índice (`track_total_hits`), tamanho médio de uma amostra de 20 registros por índice, JSON como a API devolve:

| Escopo | Registros (processo × grau) | JSON bruto |
|---|---|---|
| RJ: TJRJ 24,2 mi; TRF2 4,6 mi; TRT1 2,7 mi; TRE-RJ 0,2 mi | 31,7 mi | ≈ 385 GB |
| Brasil (90 índices; TRE-DF falhou) | 366 mi | ≈ 5,3 TB |

O tamanho médio vem de amostras pequenas e varia muito (TRT1 ≈ 50 KB por registro, TRF2 ≈ 2,7 KB): ordem de grandeza, não medida exata. Baixar tudo, a ≈ 30 s por página de até 10 mil registros (limite de página não verificado), levaria ≈ 1 dia para o RJ e ≈ 2 semanas para o Brasil, sem contar o limite de requisições. **E não resolve a descoberta por CPF**, porque o DataJud não tem as partes: só serve combinado com os nomes do DJEN.

**Conclusão:** espaço e processamento não são o obstáculo; cabem num servidor comum. A base A de 5 anos tem o tamanho de um pendrive. O que pesa na Fase 4 é a **LGPD**: a base guardaria nome e processos de cerca de 15 milhões de publicações por ano de pessoas que não autorizaram nada. A base B ainda guarda o teor das decisões.

## 5. O que não será feito

- Burlar captcha ou outra proteção dos sites dos tribunais.
- Usar vários IPs para contornar limite de requisições (o DJEN chama isso de uso abusivo).
- ~~Buscar ações trabalhistas pelo nome ou CPF da parte.~~ (Plano original; liberado em 20/12/2026, JURIDICO item 15.)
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
