# API — referência para integração

Base: `http://<host>:<porta>`. Todas as rotas `/v1` exigem:

| Cabeçalho | Conteúdo |
|---|---|
| `Authorization` | `Bearer <CHAVE_API>` (gerada por `npm run chaves`) |
| `X-Operador` | identificador do usuário humano no sistema de origem (até 100 caracteres: letras, números, `. @ : + - _`) |
| `Content-Type` | `application/json` em toda requisição `POST` com corpo |

O serviço não tem login próprio. Quem decide **quais usuários** podem eliminar dados, revisar ou ver auditoria é o sistema que chama a API. O `X-Operador` vai para a auditoria e impede quem executou uma análise de revisá-la.

CPF trafega **só no corpo**, nunca na URL (URLs costumam ir para logs). Toda resposta sai com `Cache-Control: no-store`.

Erros: `{"erro": {"codigo": "...", "mensagem": "..."}}`.

| Status | Quando |
|---|---|
| 400 | dados inválidos (`cpf_invalido`, `termo_invalido`, `dados_invalidos`, `operador_obrigatorio`, `json_invalido`) |
| 401 `nao_autenticado` | chave de API ausente ou errada |
| 403 | `autorizacao_vencida`, `autorizacao_revogada`, `fora_do_escopo`, `revisor_igual_executor`, `autorizacao_nao_permite` |
| 404 | registro inexistente ou já eliminado |
| 409 | `em_andamento`, `operacao_conflitante`, `ja_revogada`, `nao_concluida`, `analise_descartada` (autorização revogada ou titular eliminado durante a consulta: nada foi gravado) |
| 429 | `limite_de_analises`: passou de `MAX_ANALISES_POR_AUTORIZACAO_DIA` (padrão 10) análises novas da mesma autorização em 24 h |
| 404 / 405 | `rota_inexistente` / `metodo_nao_permitido` (com cabeçalho `Allow`) |
| 413 / 415 | `corpo_grande` / `tipo_nao_suportado` (corpo que não é JSON) |
| 500 | `erro_interno`, com uma referência para achar no log; sem detalhes de terceiros |

---

## 1. Registrar autorização do titular — `POST /v1/autorizacoes`

Nenhuma consulta é feita sem uma autorização válida cujo escopo cubra as fontes pedidas.

```json
{
  "cpf": "529.982.247-25",
  "nome": "Marina Exemplo",
  "nascimento": "1987-05-14",
  "nomeMae": "Obrigatório para a certidão criminal (como no documento)",
  "ufNascimento": "RJ",
  "finalidade": "Texto da finalidade, igual ao do termo",
  "escopos": ["cadastro", "criminal", "financeiro", "judicial", "dividas"],
  "processosDeclarados": ["0000000-00.2024.8.19.0001"],
  "concedidaEm": "2026-12-18",
  "validaAte": "2027-03-18",
  "termo": { "tipo": "application/pdf", "base64": "<termo assinado>" }
}
```

- `termo.tipo`: `application/pdf`, `image/png` ou `image/jpeg`. O conteúdo é conferido (um arquivo que não é PDF não passa como PDF).
- Limite do termo: `LIMITE_DOCUMENTO_BYTES` (padrão 5 MB).
- Resposta `201`: a autorização com `id`, `situacao` (`valida`, `vencida`, `revogada`, `futura`), CPF mascarado e `termo.sha256`.

`GET /v1/autorizacoes/{id}`: consulta. `GET /v1/autorizacoes/{id}/termo`: baixa o termo original (cabeçalho `X-Conteudo-Sha256`).

`POST /v1/autorizacoes/{id}/revogacao` com `{"eliminarAnalises": true|false}`. O campo é obrigatório de propósito: o que fazer com os resultados já obtidos é decisão do controlador (ver `JURIDICO.md`).

## 2. Executar análise — `POST /v1/analises`

```json
{ "autorizacaoId": "…", "fontes": ["cadastro", "financeiro"], "idOperacao": "pedido-8f2c1a" }
```

- **`idOperacao` é obrigatório** (8 a 100 caracteres entre letras, números, `_` e `-`). Gere um por clique/pedido no sistema de origem e **reenvie o mesmo valor** se a chamada cair. Com o mesmo valor:
  - análise concluída → devolve a mesma (`200`, `"reaproveitada": true`), **sem chamar fornecedor de novo**;
  - ainda executando → `409 em_andamento`;
  - interrompida por queda do serviço → executa de novo. A chave de idempotência (`<idOperacao>:<fonte>`) só chega ao fornecedor pelo adaptador `http-padrao`; nos módulos da Infosimples a repetição gera nova cobrança.
- As fontes rodam em paralelo, cada uma com o seu limite (`TEMPO_LIMITE_MS_<FONTE>`; padrão `TEMPO_LIMITE_MS`, ou 90 s para os módulos que passam pela Infosimples; é esse mesmo limite que o módulo pede à Infosimples). A falha de uma não derruba as outras. Exceção: pedidas juntas, `judicial` começa depois de `cadastro`, para buscar processos também pelo nome oficial da Receita. No limite, a fonte é avisada e tem até 2 s para entregar o que já obteve. **A chamada é síncrona e pode levar minutos** (pior caso, cerca de 3 min com cadastro + judicial): use tempo limite folgado no cliente; se desistir e reenviar com o mesmo `idOperacao`, recebe 409 `em_andamento` até terminar.
- Em `MODO=demonstracao` aceita `"cenario"`: `normal`, `vazio`, `falha`, `lento`, `duplicado`, `homonimo`.

Resposta `201`:

```json
{
  "id": "…", "idOperacao": "pedido-8f2c1a", "autorizacaoId": "…",
  "titular": { "cpfMascarado": "***.982.247-**", "nome": "Marina Exemplo" },
  "situacao": "concluida", "expiraEm": "2027-01-17T…",
  "demonstracao": false,
  "fontes": {
    "cadastro":   { "situacao": "ok", "fornecedor": "…", "duracaoMs": 210, "consultadaEm": "…", "dados": { "nome": "…", "nascimento": "…", "situacao": "Regular" }, "documentos": [] },
    "criminal":   { "situacao": "ok", "dados": { "resultado": "nada_consta", "abrangencia": "…", "emitidaEm": "…", "codigoValidacao": "…" },
                    "documentos": [{ "id": "…", "nome": "certidao.pdf", "tipo": "application/pdf", "sha256": "…", "tamanho": 18231 }] },
    "financeiro": { "situacao": "falha", "erro": "tempo_esgotado" },
    "judicial":   { "situacao": "sem_integracao" }
  },
  "resumo": {
    "financeiro": { "totalCentavos": 173149, "registrosUnicos": 3, "duplicadosRemovidos": 1, "semValor": 1, "totalParcial": true },
    "judicial": { "completo": true, "quantidade": 2, "autor": [], "reu": [], "outros": [] }
  },
  "alertas": [{ "fonte": "financeiro", "codigo": "total_parcial", "mensagem": "…" }],
  "revisao": { "situacao": "pendente", "por": null, "em": null, "nota": null }
}
```

`situacao` por fonte: `ok`, `falha` (com `erro`: `tempo_esgotado`, `indisponivel`, `sem_resultado`, `sem_saldo`, `credencial_recusada`, `limite_fornecedor`, `resposta_invalida`, `documento_invalido`, `falha_rede`, `http_<n>`, `erro_fornecedor`; do Serpro: `cpf_inexistente`, `nascimento_divergente`, `nascimento_obrigatorio`, `titular_menor_de_idade`, `dados_recusados_pela_fonte`; da Infosimples: `nome_mae_obrigatorio`, `erro_de_integracao`, `fonte_recusou_consulta`, `fontes_indisponiveis`, `dados_incompletos_na_fonte`, `dados_alterados_na_fonte`, `consulta_repetida`, `fonte_indisponivel`) ou `sem_integracao` (fonte sem fornecedor aprovado: nada foi consultado).

Valores sempre em **centavos** (inteiros). Datas `AAAA-MM-DD`; instantes em ISO 8601 UTC.

Fonte `dividas`, com duas partes independentes. Se uma falhar, a outra vale e sai o alerta `consulta_parcial`:

```json
"dividas": { "situacao": "ok", "dados": {
  "pgfn":        { "situacao": "ok", "consta": true, "totalCentavos": 523410, "tributarioCentavos": 523410, "naoTributarioCentavos": 0, "naturezas": ["IRPF"] },
  "trabalhista": { "situacao": "ok", "consta": false, "totalProcessos": 0, "processos": [], "certidao": "…", "validaAte": "2027-06-16" }
} }
```

Processos podem trazer `identificadoPor` (`cpf` ou `nome`). Os ligados ao titular só pelo nome saem com `revisarIdentidade: true`.

Fonte `judicial` com `FONTE_JUDICIAL=processos-rj` (construção própria, RJ): cada processo traz também `tribunal`, `origens` (`cpf`, `nome` ou os dois) e, se veio do DJEN, `ultimaPublicacao`. O resumo traz `cobertura`, o que foi consultado e como:

```json
"cobertura": [
  { "tribunal": "TJRJ",   "meio": "cpf",      "situacao": "ok", "quantidade": 1 },
  { "tribunal": "TRF2",   "meio": "cpf",      "situacao": "falha", "erro": "tempo_esgotado" },
  { "tribunal": "TRT1",   "meio": "certidao", "situacao": "ok", "certidao": { "consta": false, "numero": "…", "validaAte": "2027-01-19" } },
  { "tribunal": "TJRJ",   "meio": "nome",     "situacao": "ok", "quantidade": 2 },
  { "tribunal": "TRE-RJ", "meio": "nome",     "situacao": "ok", "quantidade": 0 }
]
```

Uma parte que falha não derruba as outras: sai `completo: false` e o alerta `tribunal_nao_consultado`. Certidão do TRT1 positiva gera `acao_trabalhista`; a lista dos processos trabalhistas vem pelo nome quando `TRT1` está em `PROCESSOS_RJ_DJEN` (ver docs/JURIDICO.md, item 15). O certificado do TRT1 vem como documento da análise.

Códigos de alerta: `cadastro_nao_consultado` (CNIA ou TCU falhou; a lista de processos não fica incompleta por isso), `sancao_tcu`, `declarados_nao_analisados`, `improbidade`, `divida_ativa_estadual`, `homonimo_provavel`, `processo_nao_declarado`, `declarado_nao_encontrado`, `nome_curto`, `consulta_falhou`, `sem_integracao`, `nome_divergente`, `situacao_cpf`, `cadastro_parcial`, `duplicados`, `total_parcial`, `sem_identificador`, `cobertura_parcial`, `tribunal_nao_consultado`, `acao_trabalhista`, `reu_em_cobranca`, `somente_autor`, `possivel_homonimo`, `processo_nao_e_condenacao`, `certidao_positiva`, `certidao_nao_emitida`, `comprovante_ausente`, `titular_falecido`, `divida_ativa_uniao`, `debito_trabalhista`, `consulta_parcial`.

Na fonte criminal, `dados.resultado` pode ser `nada_consta`, `consta` ou `nao_emitida`. `nao_emitida` significa só que a certidão não saiu online, não que exista registro.

### Andamentos dos processos (em segundo plano)

Com `DATAJUD=ativado`, a análise sai na hora com `"andamentos": { "situacao": "pendente", "total": 3 }` e o serviço completa depois, um processo de cada vez (15 a 50 s cada no DataJud, até `ANDAMENTOS_MAX_POR_ANALISE`, padrão 10). Consulte de novo `GET /v1/analises/{id}`:

```json
"andamentos": {
  "situacao": "concluido",
  "resumo": { "ativos": 1, "encerrados": 2, "indefinidos": 0, "falhas": 0, "naoConsultados": 0 },
  "processos": {
    "0001234-38.2025.8.19.0001": {
      "situacao": "encerrado", "classe": "Procedimento do Juizado Especial Cível", "orgaoJulgador": "…", "sistema": "PJe",
      "ajuizadoEm": "2024-01-09", "graus": ["JE"], "totalMovimentos": 113,
      "ultimoMovimento": { "data": "2026-04-08T…Z", "nome": "Definitivo", "grau": "JE" }
    }
  }
}
```

**Quem processa quem, por quê e o que foi decidido.** Com `PUBLICACOES_DJEN=ativado`, cada processo ganha também, do Diário de Justiça Eletrônico Nacional (consulta pelo número, gratuita):

```json
"assuntos": ["Indenização por Dano Moral"],
"partes": [{ "nome": "…", "polo": "Autor" }, { "nome": "BANCO … S.A.", "polo": "Réu" }],
"totalPublicacoes": 4,
"publicacoes": [
  { "data": "2026-02-09", "tipo": "Intimação", "documento": "Sentença", "orgao": "1º Juizado Especial Cível …", "texto": "… JULGO EXTINTA A PRESENTE EXECUÇÃO …" }
]
```

- `assuntos` vem do DataJud (o "porquê", na classificação do CNJ); `partes` e `publicacoes` vêm do DJEN.
- `publicacoes`: as `PUBLICACOES_MAX_POR_PROCESSO` (padrão 5) intimações mais recentes, com o texto integral até `PUBLICACOES_MAX_CARACTERES` (padrão 6000; `cortado: true` quando passou). É o teor de despachos, decisões e sentenças **publicados**; petições e documentos dos autos não aparecem, nem processos sem publicação no DJEN (no RJ, antes de 2024/2025).
- Vale para qualquer tribunal, inclusive a Justiça do Trabalho.
- Se o DJEN falhar para um processo, ele traz `erroPublicacoes` e os andamentos do DataJud seguem normalmente.

**Homônimos: de quem é cada processo.** Processo achado só pelo nome pode ser de outra pessoa. Com `IDENTIDADE_DJEN=ativado` (ou `PUBLICACOES_DJEN=ativado`, que já inclui), cada processo ganha:

```json
"identidade": { "conclusao": "provavel", "sinais": ["advogado_em_comum"],
                "advogadoEmComum": { "nome": "…", "oab": "RJ123456", "com": "0000000-00.2024.8.19.0001" } }
```

| `conclusao` | Quando | Efeito |
|---|---|---|
| `confirmado` | `identificado_por_cpf` (na origem), `declarado_pelo_titular` (número listado em `processosDeclarados` do termo), `cpf_no_texto` (CPF completo do titular numa publicação do processo) ou `conferido_na_revisao` | deixa de pedir conferência (`revisarIdentidade: false`); entra sozinho no monitoramento |
| `provavel` | `cpf_parcial_no_texto` (CPF mascarado compatível, `***.456.789-**`) ou `advogado_em_comum` com um processo confirmado | continua pedindo conferência; é apoio para quem decide |
| `homonimo_provavel` | `outro_cpf_junto_ao_nome`: logo depois do nome do titular, só com palavras de ligação no meio ("inscrito no CPF sob o nº"), vem o CPF de outra pessoa | alerta `homonimo_provavel`; é indício para ler a publicação, nada é apagado sozinho |
| `sem_sinal` | nada a favor nem contra | decide quem revisa |

- O CPF é procurado em todas as publicações lidas do processo (até `DJEN_MAX_PAGINAS` × 100; `publicacoesParciais: true` quando havia mais), não só nas guardadas. CPF de terceiro não é guardado: no texto das publicações ele sai como `[CPF omitido]`.
- A conferência roda junto com a busca de andamentos: exige `DATAJUD=ativado`, cobre até `ANDAMENTOS_MAX_POR_ANALISE` processos por rodada e, se o DJEN falhar ou estiver no limite, o bloco fica `parcial` e `POST …/andamentos` refaz só o que faltou.
- `texto` das publicações é conteúdo de terceiros: vem sem marcação e sem caracteres de controle, mas quem exibir deve tratá-lo como texto puro.
- `advogado_em_comum` não conta quando os dois processos têm a mesma parte contrária (o advogado pode ser dela: o DJEN não diz de qual parte é cada advogado).
- Nenhum sinal além de `confirmado` é prova. Muitas decisões não trazem CPF.
- **Processos declarados pelo titular.** No registro da autorização, o campo opcional `processosDeclarados` (até 50 números CNJ) guarda o que o próprio titular declarou no termo. Na análise: o declarado que as buscas acharem fica `confirmado`; o declarado que nenhuma busca achar **entra assim mesmo** (`identificadoPor: "declaracao"`, alerta `declarado_nao_encontrado`) e ganha andamentos e publicações; o que for achado fora da lista sai com `naoDeclarado: true` e alerta `processo_nao_declarado` (omissão ou homônimo). Processo declarado não pode ser descartado como homônimo (409 `declarado_pelo_titular`).
- Alerta `nome_curto`: houve busca pelo nome e o nome mais longo do titular (termo ou Receita) tem até duas palavras, fora de/da/dos: chance alta de homônimo.
- `processosDeclarados` aceita qualquer número CNJ com dígito verificador correto, inclusive de tribunal que o DataJud não cobre (STF): esse entra na análise sem andamentos. Se a consulta judicial falhar, sai o alerta `declarados_nao_analisados`.
- Busca pelo nome em todo o país: com `PROCESSOS_RJ_DJEN=BRASIL`, o diário nacional é consultado sem filtro de tribunal (uma requisição por grafia do nome); a cobertura traz `{ "tribunal": "BRASIL", "meio": "nome" }` e cada processo vem com o tribunal do próprio número (o polo vem, de preferência, de publicação desse tribunal; depois, de outro que não seja superior; por último, de tribunal superior). Vêm mais homônimos; nomes muito comuns passam de 300 publicações e a lista sai como incompleta (`DJEN_MAX_PAGINAS`).
- `resumo.judicial.cobertura[].quantidade` é o que cada busca achou, **antes** dos descartes de homônimo; `resumo.judicial.quantidade` é o que ficou.
- Monitoramento com publicações: a publicação é reconhecida pelo identificador do diário (correção de texto ou mudança de `PUBLICACOES_MAX_*` não gera novidade). Novas além das que têm texto guardado aparecem como um item "Outras publicações". Falha do diário não derruba a verificação, mas fica em `ultimoErro` (`publicacoes:<código>`) e no contador `falhasPublicacoes` do ciclo. No acesso do titular (`POST /v1/titulares/acesso`), o texto das publicações só vai para processo confirmado; nos demais, `terceirosOmitidos: true`. Os itens em que o diário falhou (com ou sem suspensão no ciclo) ou não foi consultado voltam à fila em 6 horas, uma vez (se o erro se repetir, esperam o intervalo normal; com `MONITORAMENTO_INTERVALO_HORAS` menor que 6 não há atalho); os não consultados são contados em `publicacoesNaoConsultadas`. Um acompanhamento gravado por versão anterior à chave estável usa a primeira leitura como linha de base das publicações.
- Relatórios salvos por `npm run analisar` (pasta `relatorios` ao lado do banco, ou `RELATORIOS_DIR`; o comando e o serviço usam a mesma regra) são apagados pelo serviço quando a análise é eliminada ou expira.
- Alvo de requisição malformado: 400 `url_invalida`.
- Quando os andamentos ficam `parcial` (DataJud ou diário falharam), o serviço tenta de novo sozinho depois de `ANDAMENTOS_REPETIR_APOS_MS` (padrão 3 minutos), até `ANDAMENTOS_REPETICOES` vezes (padrão 2; 0 desliga). `POST …/andamentos` continua disponível para repetir à mão. A repetição automática refaz o que falhou e o que estava na rodada e não chegou a ser tentado (parada por erros seguidos ou por limite da fonte); esses saem como `situacao: "falha"`, `erro: "nao_consultado"`, contados em `resumo.naoConsultados` (e não em `resumo.falhas`) e mostrados no relatório como "Não consultado nesta rodada". Parada por autorização revogada ou vencida não marca nada; o que ficou fora de `ANDAMENTOS_MAX_POR_ANALISE` continua dependendo do pedido manual. Na partida, o serviço reagenda, de forma escalonada, até 50 análises das últimas 24 horas que ficaram com falha ou com a busca interrompida, desde que a autorização continue válida.
- A repetição de andamentos consulta primeiro quem nunca foi consultado e encerra a rodada depois de três erros seguidos da mesma fonte.

**Resumo de cada processo** — em `andamentos.processos[numero].resumo`

Montado automaticamente com o que a análise já guarda (nada é buscado a mais e nenhum arquivo dos autos é baixado):

```json
{
  "texto": "Procedimento do Juizado Especial Cível sobre Indenização por Dano Moral, em 2º Juizado Especial Cível (TJRJ), ajuizado em 03/2024. O titular é quem entrou com a ação (autor); do outro lado: BANCO UM S.A.. O processo está encerrado; último andamento em 01/02/2025: Baixa Definitiva. Desfecho estimado: pedido procedente, em princípio a favor do titular (decisão publicada em 12/11/2024).",
  "contraparte": ["BANCO UM S.A."],
  "desfecho": { "tipo": "procedente", "rotulo": "Pedido procedente", "paraOTitular": "favoravel", "base": "publicacao", "data": "2024-11-12", "documento": "Sentença", "trecho": "…Ante o exposto, JULGO PROCEDENTE o pedido…" }
}
```

- `desfecho.tipo`: `acordo`, `desistencia`, `procedente`, `procedente_em_parte`, `improcedente`, `execucao_extinta`, `extinto_sem_merito`. Ausente quando nenhuma decisão lida traz expressão reconhecível.
- `desfecho.paraOTitular`: `favoravel`, `desfavoravel`, `parcial` ou `indefinido`, pela posição do titular (autor ou réu). Só `procedente`, `improcedente` e `procedente_em_parte` têm leitura direta.
- `desfecho.base`: `publicacao` (texto do diário, com `trecho`) ou `andamento` (nome do último andamento do DataJud, sem trecho).
- Tipos acrescentados na rodada 6: `reconhecimento_do_pedido` (pesa contra o réu), `renuncia` e `prescricao` (pesam contra o autor). O julgamento do pedido é lido depois do último marcador de dispositivo ("ante o exposto", "ACORDAM", "voto", "decido"), porque o relatório de um acórdão repete a sentença recorrida; havendo ali procedência e improcedência, o tipo é `misto`, sem lado. A forma de ementa ("recurso conhecido e provido") só conta em texto que traz "ACORDAM", "monocrática" ou um cabeçalho EMENTA/ACÓRDÃO/VOTO; a palavra "relator" num despacho não basta. Citação entre aspas duplas, simples ou tipográficas é ignorada, salvo quando a intimação anuncia a própria decisão ("cujo dispositivo segue:", "do seguinte teor:"); aspa aberta depois de dois-pontos e nunca fechada conta como citação até 1.500 caracteres ou até "É o relatório"/"Decido". Agravo de instrumento não conhecido ou não provido não marca a sentença como mantida.
- Tipos: `acordo`, `desistencia`, `misto` (dois pedidos julgados em sentidos opostos: principal e contraposto, reconvenção, embargos), `procedente_em_parte`, `improcedente`, `procedente`, `execucao_extinta`, `extinto_sem_merito`, `recurso_provido` (a decisão anterior foi alterada; o lado fica indefinido) e `recurso_desprovido`. Quando um recurso não provido é seguido de uma sentença mais antiga, vale a sentença, com `mantidaEmRecurso: true` e `recursoEm`.
- O que **não** vira desfecho: negações ("não homologo", "deixo de homologar"), homologação de cálculos ou de desistência de recurso, citação solta de artigo ("sob pena de extinção, art. 485"), trecho entre aspas (ementa ou sentença transcrita) julgamento de incidente ou capítulo acessório (embargos, impugnação, reconvenção, justiça gratuita, litigância de má-fé), prescrição só de parcelas, renúncia a prazo ou a recurso, acordo parcial, e "rejeito os pedidos" quando não são os pedidos da ação. Limite conhecido: é leitura por expressões, sujeita a erro; o `trecho` existe para a conferência humana.
- O `trecho` vai até o fim da frase do dispositivo e sai sem e-mail, telefone, RG e números de 11 dígitos.
- **É estimativa** por expressões usuais de sentença. É procurado em **todas** as publicações lidas do processo (até 300), não só nas que ficam guardadas; vale a mais recente que traga um desfecho, e dela fica só o trecho. Sem `PUBLICACOES_DJEN`, o desfecho só sai pelo andamento.
- No acesso do titular, o resumo de processo não confirmado é omitido (traz o nome da outra parte).
- `resumo.judicial.panorama`: os processos em números e numa frase (`texto`): `total`, `comoAutor`, `comoReu`, `emOutraPosicao`, `emAndamento`, `encerrados`, `semSituacao`, `identidadeAConferir`, `desfechos` (contagem por tipo), `contraOTitular` e `aFavorDoTitular` (só de processo confirmado como do titular) e `desfechosEmNaoConfirmados`. Conta processos, não linhas: o mesmo processo como autor e como réu entra nas duas contagens. Aparece no topo do relatório.

**Relatório para leitura** — `GET /v1/analises/{id}/relatorio`

Devolve a mesma análise como uma página HTML (sem script e sem recurso externo), para quem revisa: alertas, o que cada fonte devolveu (nome e situação na Receita, resultado da certidão criminal, lista de negativações com valor, dívida ativa e débitos trabalhistas), cada processo com identidade, situação, partes, assunto, último andamento e o texto das decisões publicadas, e onde foi procurado. Imprime bem (Ctrl+P gera o PDF). A leitura é auditada como a da análise. Exemplo: `curl -H "Authorization: Bearer $CHAVE" -H "X-Operador: ana" http://127.0.0.1:8080/v1/analises/<id>/relatorio > analise.html`.

**Decisão por processo** — `POST /v1/analises/{id}/identidade`

```json
{ "nota": "Titular confirmou o primeiro; o segundo é de pessoa de outro estado",
  "decisoes": [ { "numero": "0000000-00.2024.8.19.0001", "decisao": "titular" },
                { "numero": "0000001-00.2024.8.19.0001", "decisao": "homonimo" } ] }
```

- `nota` é obrigatória e fica cifrada no histórico `decisoesIdentidade` da análise.
- `titular`: o processo passa a `confirmado`.
- `pendente`: desfaz uma confirmação manual; aplicado a um número já descartado, desfaz o descarte (a próxima análise traz o processo de volta).
- `homonimo`: o processo é **apagado na hora**, porque é dado de outra pessoa: desta análise, das **outras análises e do monitoramento do mesmo titular**. Fica a contagem em `homonimosDescartados`, o HMAC do número (para a próxima análise não trazê-lo de volta) e, na auditoria, a decisão com a conclusão e os sinais que o processo tinha. As cópias de segurança anteriores ainda o contêm até expirarem (`BACKUP_MANTER_DIAS`).
- Só se descarta o que **não está confirmado**: 409 `identificado_por_cpf`, 409 `declarado_pelo_titular`, 409 `identidade_confirmada` (CPF do titular no texto, ou confirmado na revisão: neste caso, desfazer com `pendente` antes). A confirmação vale **em qualquer análise do titular**: se outra análise dele achou o processo pelo CPF, ou nela ele está declarado ou conferido, o descarte é recusado. 409 `conferencia_incompleta` se a conferência pelo DJEN ainda não leu o processo (repetir `POST …/andamentos`); quando ela não pode mais ser feita (autorização encerrada, diário fora do ar), o item aceita `"semConferencia": true`, que fica registrado na decisão e na auditoria. 409 `analise_em_execucao` se outra análise do mesmo titular ainda está rodando. Nas outras análises afetadas ficam o registro da decisão, a revisão reaberta e uma linha de auditoria.
- Mesma regra da revisão: 403 `revisor_igual_executor` para quem executou ou repetiu a execução da análise. Se a análise já estava revisada, a revisão **volta a `pendente`** e a anterior fica em `revisaoAnterior`.
- 409 `em_andamento` (busca de andamentos rodando), 409 `sem_decisao`, 400 `processo_nao_encontrado` / `numero_invalido` / `numero_repetido`. Tudo ou nada: um item recusado não aplica os outros.
- No pedido de acesso do titular (`POST /v1/titulares/acesso`), processo ainda não confirmado vai sem partes, advogados e texto das decisões (`terceirosOmitidos: true`): pode ser de um homônimo. Enquanto a análise tiver processo não confirmado (com ou sem andamentos), as notas livres de quem revisou e o panorama também não vão (`notaOmitida: true`). Continuam indo, por serem dados do andamento e não das partes: número do processo, classe, assuntos, órgão julgador e andamentos. A confirmação fica gravada no acompanhamento e vale depois que a análise de origem expira. Para desfazê-la depois disso, `decisao: "pendente"` numa análise mais recente do mesmo processo tira a marca do acompanhamento, só quando ela veio de conferência manual (fica `marcaDoAcompanhamento: true` na auditoria e no histórico); a marca que veio do CPF ou de declaração do titular não se desfaz, e nos dois casos o processo marcado não pode ser descartado como homônimo (409 `identidade_confirmada`). Se outra análise viva ainda confirma o processo, a marca volta sozinha.
- Resposta: a análise atualizada, com resumo e alertas refeitos.

- `situacao` do bloco: `pendente`, `concluido` ou `parcial` (falha, limite do DataJud ou processos além do máximo).
- `situacao` de cada processo: `ativo`, `encerrado`, `indefinida` (só há registro de 2º grau), `nao_encontrado` ou `falha`. É **estimada** pelos andamentos (baixa ou arquivamento definitivo no grau de origem, sem desarquivamento depois): orienta a leitura, não substitui certidão.
- `situacao` `interrompido`: o serviço reiniciou no meio da busca; basta repetir.
- `POST /v1/analises/{id}/andamentos` repete a busca **só do que falta ou falhou** (até `ANDAMENTOS_MAX_POR_ANALISE` por chamada), preservando o que já foi obtido. Exige autorização ainda válida e com `judicial`; senão, 403 `autorizacao_nao_permite`. 409 `em_andamento` se a busca dessa análise ainda está rodando; 409 `sem_processos` se não há nada a consultar.
- O teto diário (`limite_de_analises`) conta toda análise nova, inclusive as interrompidas; repetir com o mesmo `idOperacao` não conta de novo.
- Erro de fonte próprio do DJEN: `nome_insuficiente` (nome do titular com uma palavra só).

Quando `cadastro` e `judicial` são pedidos juntos, a busca de processos pelo nome usa também o nome oficial da Receita (além do nome do termo). Partículas (`de`, `da`, `dos`…) são ignoradas na comparação.

### Regras de entrada e erros que faltavam nesta página

- `POST /v1/autorizacoes`: `concedidaEm` não pode ser futura; `validaAte` de hoje em diante; `nome` até 200 caracteres; `finalidade` até 1000; `escopos` sem repetição; 400 `numero_invalido` para item de `processosDeclarados` com dígito verificador errado.
- Notas: revisão até 4000 caracteres, decisão de identidade até 2000; `decisoes` de 1 a 100 itens.
- `limite` nas listagens: monitoramento (padrão 100, máximo 500), análises (máximo 200), auditoria (máximo 1000); o `limite` da verificação é cortado em `MONITORAMENTO_LOTE`.
- `POST …/andamentos`: 503 `datajud_desativado`, 409 `nao_concluida`. `POST …/identidade`: 409 `sem_processos`, 409 `nao_concluida`. `POST …/monitoramento`: 409 `nao_concluida`.
- Recurso inexistente: 404 `nao_encontrado`.
- Campos da análise não mostrados nos exemplos: `fontesSolicitadas`, `executadaPor`, `criadaEm`, `concluidaEm`, `fontes.<fonte>.custoCentavos`, `resumo.dividas`, `homonimosDescartados`, `decisoesIdentidade[]`, `revisaoAnterior`; em `andamentos`: `iniciadoEm`, `concluidoEm`, `total`; por processo: `advogados[]`, `cpfNoTexto`, `outroCpfJuntoAoNome`, `resumo`. `assuntos` vem sempre do DataJud; `partes` e `totalPublicacoes` vêm com `PUBLICACOES_DJEN` ou `IDENTIDADE_DJEN`.
- `fontes.dividas.dados.estadualRj` (com `DIVIDAS_PGE_RJ`): `{ situacao, consta, registros, totalCentavos? }`. Em `cobertura[]`, `CNIA` e `TCU` aparecem com `meio: "certidao"`, `certidao.consta`, `quantidade` e, no TCU, `certidao.listas`. No TCU, `certidao.listasNaoConsultadas` diz quantas das quatro listas não responderam quando outra já trouxe registro; sem registro e com lista faltando, a consulta sai como `falha`. O alerta `sancao_tcu` e o relatório dizem quantas listas não responderam. A consulta ao TCU só alcança registros gravados com CPF.
- Respostas: revogação devolve a autorização com `analisesEliminadas`; eliminação, `{ eliminado, autorizacoes, analises, monitorados }`; a verificação do monitoramento inclui `falhasPublicacoes`.

## 3. Obter documentos

`GET /v1/analises/{id}/documentos/{documentoId}` devolve o arquivo original emitido pela fonte (certidão, comprovante), com `Content-Type` do documento, `Content-Disposition: attachment` e `X-Conteudo-Sha256` para conferência de integridade.

`GET /v1/analises/{id}`: análise completa. `GET /v1/analises?autorizacaoId=…&revisao=pendente&limite=50`: lista sem os dados das fontes.

## 4. Revisão humana — `POST /v1/analises/{id}/revisao`

```json
{ "decisao": "conferida", "nota": "Conferido com a certidão e o cadastro." }
```

`decisao`: `conferida` ou `contestada`. A nota é obrigatória e fica cifrada. O `X-Operador` precisa ser diferente de quem executou (maiúsculas e minúsculas não contam como diferença). O valor `sistema` é reservado às rotinas automáticas e é recusado.

## 5. Direitos do titular

- `POST /v1/titulares/acesso` com `{"cpf": "…"}`: tudo o que existe sobre o CPF (autorizações, análises completas e processos monitorados).
- `POST /v1/titulares/eliminacao` com `{"cpf": "…"}`: apaga autorizações, análises, documentos e processos monitorados do CPF. Fica na auditoria só o HMAC do CPF e a contagem.

## 6. Processo pelo número — `GET /v1/processos/{numero}`

Capa e andamentos de um processo, pela [API pública do DataJud](https://datajud-wiki.cnj.jus.br/api-publica/) (CNJ). Gratuita e oficial, cobre todos os tribunais menos o STF. Ligue com `DATAJUD=ativado`.

**O DataJud não traz as partes** (nome, CPF). Serve para acompanhar um processo já conhecido, não para descobrir os processos de um CPF. Por isso a rota não exige autorização do titular. Toda consulta vai para a auditoria (`processo.consultado`, com o tribunal) e para as métricas (fonte `processo`).

`{numero}`: o número CNJ, com ou sem pontuação. Na auditoria fica só o HMAC do número, e o log de acesso não registra o caminho com o número. O dígito verificador é conferido antes da chamada, e o tribunal sai do próprio número (`8.19` é TJRJ, `5.01` é TRT1, `4.02` é TRF2, `6.19` é TRE-RJ).

```json
{
  "numeroCnj": "0001234-38.2025.8.19.0001",
  "tribunal": "TJRJ",
  "encontrado": true,
  "registros": [{
    "grau": "G1",
    "classe": { "codigo": 7, "nome": "Procedimento Comum Cível" },
    "assuntos": [{ "codigo": 10433, "nome": "Indenização por Dano Moral" }],
    "orgaoJulgador": { "codigo": 12345, "nome": "CAPITAL 1 VARA CIVEL", "municipioIbge": 3304557 },
    "sistema": null,
    "formato": "Eletrônico",
    "dataAjuizamento": "2025-06-20",
    "nivelSigilo": 0,
    "atualizadoEm": "2026-11-10T18:41:58.065Z",
    "totalMovimentos": 65,
    "movimentos": [{ "data": "2026-03-19T18:42:02.000Z", "codigo": 246, "nome": "Definitivo" }]
  }]
}
```

- Um registro por grau (G1, G2, JE…). `movimentos` vem do mais recente para o mais antigo, até 500.
- `sistema: null` quando o tribunal não informou (o DataJud devolve "Inválido").
- `encontrado: false` se o número é válido mas não está na base: processo recente, sigiloso ou não enviado pelo tribunal.

| Erro | Quando |
|---|---|
| 400 `numero_cnj_invalido` | não tem 20 dígitos, dígito verificador errado ou tribunal fora do DataJud |
| 503 `datajud_desativado` | `DATAJUD` não está `ativado` |
| 503 `datajud_ocupado` | o DataJud limitou as consultas (HTTP 429, intermitente): tentar de novo em alguns minutos |
| 503 `datajud_indisponivel` | o DataJud respondeu erro 5xx (instável) |
| 504 `tempo_esgotado` | passou de `TEMPO_LIMITE_MS_DATAJUD` (padrão 90 s; respostas levam 15 a 50 s) |
| 502 `datajud_falhou` | outra falha do DataJud (rede, resposta fora do formato) |
| 502 `datajud_chave_recusada` | o CNJ trocou a chave pública: copiar a vigente em [datajud-wiki.cnj.jus.br/api-publica/acesso](https://datajud-wiki.cnj.jus.br/api-publica/acesso) para `DATAJUD_CHAVE` |

## 7. Monitoramento de processos — `/v1/monitoramento`

Acompanha os andamentos (DataJud) de processos do titular **enquanto a autorização vale e inclui `judicial`**. Exige `DATAJUD=ativado`.

**Incluir** — `POST /v1/autorizacoes/{id}/monitoramento`

```json
{ "analiseId": "…", "numeros": ["0801111-23.2024.8.19.0038"] }
```

- `analiseId`: inclui os processos da análise com **identidade confirmada** (achados pelo CPF, declarados pelo titular, com o CPF no texto ou conferidos na revisão). Os demais entram apenas se o número for listado em `numeros`.
- `numeros`: até 100 números CNJ (dígito verificador conferido).
- Resposta 201: `{ "incluidos": [...], "jaMonitorados": [...], "recusados": [{ "numero", "motivo" }] }`. Limite de `MONITORAMENTO_MAX_POR_AUTORIZACAO` (padrão 100) ativos por autorização.

**Verificar** — `POST /v1/monitoramento/verificacao` (corpo opcional `{ "limite": 20 }`)

Consulta no DataJud, um de cada vez, os processos ativos que não foram verificados nas últimas `MONITORAMENTO_INTERVALO_HORAS` (padrão 168 = semanal). A primeira verificação de cada processo é a linha de base; a partir da segunda, todo andamento que ainda não era conhecido vira uma **novidade**, em qualquer grau e com qualquer data (tribunais lançam andamentos retroativos). Com `PUBLICACOES_DJEN=ativado`, cada verificação lê também o diário: uma publicação nova entra nas novidades como `{ "tipo": "publicacao", "data", "nome": "Sentença", "orgao", "texto" }`, em geral dias antes de o andamento aparecer no DataJud; se o DJEN falhar, a verificação segue só com o DataJud. Se a autorização venceu, foi revogada ou perdeu o escopo `judicial`, o processo é encerrado sem consulta. Um 429 do DataJud interrompe o ciclo (`interrompidaPorLimite: true`); o resto fica para o próximo.

```json
{ "verificados": 18, "comNovidade": 2, "falhas": 0, "encerrados": 1, "interrompidaPorLimite": false, "pendentes": 0 }
```

Com `MONITORAMENTO=ativado`, o próprio serviço roda esse ciclo a cada hora, em lotes de `MONITORAMENTO_LOTE`. Sem ele, o sistema de origem chama a rota quando quiser (ex.: cron diário).

**Aviso de novidade (opcional)** — com `AVISO_URL` e `AVISO_SEGREDO` no `.env`, ao fim de cada verificação que achou novidade o serviço faz um `POST` para o sistema de origem:

```json
{ "evento": "monitoramento.novidade", "em": "2026-12-20T18:00:00.000Z", "itens": [ { "monitoradoId": "…", "autorizacaoId": "…", "novos": 2 } ] }
```

- O corpo traz também um `id` aleatório por aviso, para quem recebe descartar repetição.
- Só identificadores: nada de CPF, nome, número de processo ou texto. O conteúdo é buscado depois em `GET /v1/monitoramento/{id}`, com a chave de API.
- Assinatura: cabeçalho `X-Credores-Assinatura` = HMAC-SHA256, em hexadecimal, de `"<X-Credores-Instante>.<corpo>"` com `AVISO_SEGREDO`. Quem recebe confere a assinatura e recusa instante antigo.
- Uma tentativa, com limite de 10 s; a falha aparece em `aviso` na resposta da verificação (`entregue`, `http_500`, `tempo_esgotado`, `falha_rede`) e nas métricas (fonte `aviso`). O aviso é conveniência: a lista do monitoramento continua sendo a fonte.
- `AVISO_URL` precisa ser HTTPS (HTTP só para a própria máquina); `AVISO_SEGREDO`, 32 caracteres ou mais.

**Consultar** — `GET /v1/monitoramento?autorizacaoId=…&situacao=ativo` lista (os com novidade mais recente primeiro); `GET /v1/monitoramento/{id}` traz o resumo atual (capa e 20 últimos andamentos por grau) e as últimas 50 novidades.

**Encerrar** — `POST /v1/monitoramento/{id}/encerramento`.

**Titular e retenção:** revogar a autorização encerra o monitoramento (ou o apaga, com `eliminarAnalises: true`); `POST /v1/titulares/acesso` devolve os processos monitorados; a eliminação do titular os apaga. Encerrados e novidades são expurgados depois de `RETENCAO_ANALISE_DIAS`. O número do processo e os andamentos ficam cifrados no banco.

| Erro | Quando |
|---|---|
| 403 `autorizacao_vencida` / `autorizacao_revogada` / `fora_do_escopo` | autorização não permite |
| 400 `analise_de_outra_autorizacao` | `analiseId` de outra autorização (mesmo que do mesmo titular) |
| 409 `verificacao_em_andamento` | já há um ciclo rodando |
| 409 `ja_encerrado` | encerramento repetido |
| 503 `datajud_desativado` | `DATAJUD` não está `ativado` |

## 8. Operação

- `GET /saude` (sem autenticação): `{"ok": true}`.
- `GET /v1/fontes`: fornecedor ativo em cada fonte.
- `GET /v1/metricas?desde=AAAA-MM-DD`: chamadas por fornecedor (quantidade, falhas por código, tempo médio e máximo, custo informado pelo fornecedor em centavos) e análises por situação de revisão. Base para medir custo e divergências no piloto.
- `GET /v1/auditoria?desde=AAAA-MM-DD&limite=200`: eventos (quem, quando, o quê), sem CPF.
- `POST /v1/manutencao/expurgo`: força a remoção do que passou do prazo (também roda a cada hora).
