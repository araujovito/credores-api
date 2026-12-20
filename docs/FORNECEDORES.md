# Como ligar um fornecedor real

Cada fonte (`cadastro`, `criminal`, `financeiro`, `judicial`, `dividas`) é ligada por variável de ambiente:

```
FONTE_JUDICIAL=desativada      # padrão em produção: aparece como "sem_integracao"
FONTE_JUDICIAL=simulado        # só com MODO=demonstracao
FONTE_JUDICIAL=escavador       # carrega src/fornecedores/escavador.js
```

## O que um módulo precisa fazer

O contrato está em `src/fornecedores/contrato.js`. Um módulo exporta `criar({ fonte, env })` e devolve `{ nome, consultar(pedido) }`:

```js
'use strict'
const { exigirUrlSegura, requisitarJson, requisitarBinario } = require('./http')
const { ErroFonte } = require('./contrato')

function criar({ env }) {
  const base = exigirUrlSegura(env.ESCAVADOR_URL, 'ESCAVADOR_URL')
  const token = env.ESCAVADOR_TOKEN
  if (!token) throw new Error('Defina ESCAVADOR_TOKEN')
  return {
    nome: 'escavador',
    async consultar({ cpf, nome, idempotencia, signal }) {
      // 1. chamar a API do fornecedor (percorrendo páginas, se houver)
      // 2. traduzir para o formato do contrato
      // 3. baixar documentos originais, quando o fornecedor oferecer
      return { dados: { completo: true, processos: [/* … */] }, documentos: [] }
    },
  }
}
module.exports = { criar }
```

O serviço cuida do resto: tempo limite (`signal`), validação da resposta, cifra dos documentos, gravação, alertas e métricas. Se a resposta sair do formato, a fonte vira `falha: resposta_invalida` e nada é gravado como se fosse válido.

`src/fornecedores/http.js` já resolve:
- HTTPS obrigatório (HTTP só em `localhost`);
- tempo limite via `signal`;
- cabeçalho `Idempotency-Key`;
- redirecionamento bloqueado;
- tradução de 401/403/404/429/5xx em códigos de erro sem dado pessoal.

`src/fornecedores/http-padrao.js` é um adaptador pronto para um serviço que já responda no formato do contrato.

## Situação por fonte

| Fonte | Módulo | Situação |
|---|---|---|
| cadastro | `infosimples-receita-cpf` | **Em uso, testado com dado real** em 18/12/2026: situação, nome, inscrição, óbito e comprovante. R$ 0,26 por consulta. Exige nascimento. Não precisa de contrato com o Serpro. |
| dividas | `infosimples-dividas` | **Em uso, testado com dado real.** Consulta em paralelo a PGFN (dívida ativa da União e do FGTS) e a CNDT do TST (devedores trabalhistas, nacional), com certidão em PDF. R$ 0,58 por consulta (0,32 + 0,26). |
| cadastro (alternativa) | `serpro` | **Pronto.** Escrito a partir da documentação oficial da Consulta CPF v3 e testado contra servidor que reproduz as respostas, os códigos de erro e os CPFs de teste dela. O endpoint real foi chamado e respondeu, mas pediu credencial. Falta a credencial. |
| judicial | `processos-rj` | **Pronto, construção própria (20/12/2026).** Infosimples por CPF (TJRJ e TRF2 eproc, certidão do TRT1; ≈ R$ 0,78) + opcionalmente DJEN pelo nome (`PROCESSOS_RJ_DJEN`, vazio por padrão; grátis). Chamadas reais com CPF autorizado em 20/12 voltaram sem processo (612); o formato da lista com processos segue a documentação da Infosimples e **ainda não foi visto em resposta real**. DJEN conferido ao vivo. |
| judicial (alternativa) | `escavador` | **Pronto.** Escrito a partir da documentação oficial da API v2 (`/api/v2/envolvido/processos`), com paginação por cursor e custo pelo cabeçalho `Creditos-Utilizados`. Falta o token. |
| financeiro | — | Sem módulo. A Infosimples **não tem** Serasa, SPC nem Boa Vista: conferido no catálogo público de 852 APIs. Protesto só aparece o da dívida ativa de MG. Negativação em birô de crédito particular continua dependendo da Jusfy ou de contrato com a Serasa.  a Serasa entrega o layout da API pelo representante comercial ou pela central (11) 3003-7372, segundo o [portal de integração](https://www.serasaexperian.com.br/portal-integracao/). Também há intermediários, como TecnoSpeed e Asaas. |
| criminal | `infosimples-pf` | **Funcionando na fonte real.** Em 18/12/2026 emitiu uma certidão da PF de verdade, com a autorização do titular: nada consta, PDF oficial com QR Code, 3 s, R$ 0,26. |

### Infosimples: catálogo e o que foi testado

- O catálogo público está em `https://infosimples.com/consultas/apis.json`: 852 APIs, com parâmetros, campos e adicional de preço. Foi a partir dele que estas fontes foram escolhidas.
- Base comum em `src/fornecedores/infosimples.js`: código no corpo da resposta, custo de `header.price`, comprovante de `site_receipt`. O timeout enviado nunca fica abaixo de 15 s, porque abaixo disso a API responde 604.
- Para processos **não** há na Infosimples uma busca nacional por CPF. As APIs de tribunal exigem filtros: o TJRJ pede comarca e período, e o TRF2 respondeu "peça restrita". A busca por CPF em todos os tribunais continua sendo o Escavador. **[Registro de 18/12/2026. Depois disso entraram TJRJ e TRF2 eproc por CPF e a certidão do TRT1: ver "processos-rj" adiante.]**
- **Processos no RJ pela Infosimples, testados em 18/12/2026 e descartados na época** (a certidão do TRT1 foi adotada depois, no `processos-rj`):
  - `tribunal/trf2/certidao` expirou depois de 120 s (605, não cobrado), então não dá para depender dela;
  - `tribunal/trt1/ceat` respondeu em 18 s (R$ 0,26), mas só diz se há ação trabalhista, sem lista, polo ou valor. Quem processou o antigo empregador também "consta", o que confundiria o relatório. Débito trabalhista já aparece na CNDT, que fica na fonte `dividas`.
- A **PGFN demora até cerca de 20 s** e devolve 612 ("nenhum devedor"), que **é cobrado e significa não consta**. Use `TEMPO_LIMITE_MS_DIVIDAS=60000`.

### Infosimples (criminal)

- **Chamada:** `POST https://api.infosimples.com/api/v2/consultas/antecedentes-criminais/pf/emit`, formulário com `token`, `nome`, `birthdate`, `cpf`, `nome_mae`, `uf_nascimento` (se houver) e `timeout` (em segundos, enviado como o nosso limite menos 5).
- **Nome da mãe é obrigatório na prática.** A documentação o lista como opcional, mas no teste real, sem ele, a PF recusou (608) e **a chamada foi cobrada**. O módulo agora recusa antes de chamar (`nome_mae_obrigatorio`). Registre `nomeMae` na autorização, exatamente como no documento.
- **Resultado:**
  - `conseguiu_emitir_certidao_negativa = true` vira `nada_consta`, com código de validação, emissão e validade;
  - `false`, ou o código 620 ("entre em contato com um posto de atendimento"), vira **`nao_emitida`**, nunca `consta`. A própria fonte avisa que o não fornecimento do atestado não implica pendência criminal. Sai o alerta `certidao_nao_emitida`.
- **Comprovante:** `site_receipt` (PDF ou HTML) é baixado e guardado como documento. Se falhar, a certidão é mantida e sai o alerta `comprovante_ausente`.
- **Erros:**
  - 601/603: `credencial_recusada`;
  - 605: `tempo_esgotado`;
  - 606/607/608: `dados_recusados_pela_fonte`;
  - 611: `dados_incompletos_na_fonte`;
  - 612: `sem_resultado`;
  - 619: `dados_alterados_na_fonte`;
  - 622: `consulta_repetida`;
  - captcha, sobrecarga e indisponibilidade: `fonte_indisponivel`.
- **Cobrança, segundo a documentação:** são cobrados 200, 606, 607, 608, 611, 612, 619 e 620. O preço vem em `header.price` e vai para as métricas, inclusive nos erros cobrados. Esta API tem adicional de R$ 0,04 por chamada; o exemplo da documentação mostra R$ 0,24.
- **Tempo:** a emissão pode passar de 30 s. Use `TEMPO_LIMITE_MS_CRIMINAL=90000`.

### Certidão criminal: outras opções verificadas

- **API oficial da PF** ([Conecta gov.br](https://www.gov.br/conecta/catalogo/apis/antecedentes-criminais)): o acesso é só para "órgão Público Federal e Estadual". Ela devolve número do requerimento e mensagem ("Nada consta" ou comparecimento a uma unidade da PF). Pelo próprio catálogo, não emite certidão "consta", por causa dos homônimos.
- **Infosimples** ([página do produto](https://infosimples.com/consultas/antecedentes-criminais-pf-emit/)): emite a certidão da PF a partir do portal público. Parâmetros: nome, nascimento, CPF, nome da mãe, nome do pai e UF de nascimento. Retorno: código, número, emissão, validade e se conseguiu emitir negativa. A documentação da API só abre com conta, então o módulo fica para depois do cadastro.
- **Direct Data** ([catálogo](https://directd.com.br/central-de-ajuda/apis/catalogo/PoliciaFederalAntecedentesCriminais)): certidão federal e certidões de 18 Tribunais de Justiça.
- Em qualquer opção, a certidão federal não cobre registros estaduais. Pela PF, quem tem homônimo pode não conseguir emitir pela internet: o módulo devolve `resultado: "nao_emitida"` (com alerta), nunca "nada consta". Registre `nomeMae` na autorização, porque é pedido por essas fontes.

### Serpro (cadastro)

- **Credenciais:** `SERPRO_CONSUMER_KEY` e `SERPRO_CONSUMER_SECRET`, obtidas na área do cliente após contratar. O adaptador pede o token OAuth, guarda por até 1 hora, compartilha a renovação entre consultas simultâneas e renova sozinho se receber 401.
- **Trial:** `SERPRO_CAMINHO=/consulta-cpf-df-trial/v3` e `SERPRO_TOKEN` com o token da página de demonstração da loja do Serpro. O token que aparece no exemplo da documentação não é aceito: em 18/12/2026 o Trial respondeu 401 com ele. No Trial só funcionam os CPFs fictícios da documentação.
- **Exige data de nascimento:** registre `nascimento` na autorização. Sem ela, o adaptador recusa antes de chamar (`nascimento_obrigatorio`) e não gasta consulta.
- **Erros próprios:**
  - `cpf_inexistente`
  - `nascimento_divergente`, que também serve como conferência de identidade
  - `titular_menor_de_idade` (422/451)
  - `dados_recusados_pela_fonte` (400)
- **Cobrança, segundo a documentação:** 200, 206 e 404 são cobrados; 400, 401, 403 e 5xx não. Resposta 206 sai com `parcial: true` e gera o alerta `cadastro_parcial`.

### Processos no RJ, construção própria (judicial)

- **Pelo CPF (Infosimples):** `tribunal/tjrj/processo-eproc` (`lista_processos`), `tribunal/trf2/processo-eproc` (`processos_lista`) e `tribunal/trt1/ceat` (só `conseguiu_emitir_certidao_negativa`). Código 612 = nenhum processo. Polo pelo nome do titular entre `autor` e `reu`; se não aparecer, "Não identificado".
- **Pelo nome (DJEN):** `GET https://comunicaapi.pje.jus.br/api/v1/comunicacao?nomeParte=…&siglaTribunal=…&itensPorPagina=100`, sem data (a API devolve da mais recente para a mais antiga), até `DJEN_MAX_PAGINAS`. A busca da API é aproximada; ficam só os destinatários com nome **igual** ao do titular (acento, caixa e partículas como "de"/"da" ignorados), nas grafias do termo e da Receita. O texto da publicação não é guardado. Nome de uma palavra só é recusado.
- **Justiça do Trabalho pelo nome:** o DJEN responde e o módulo aceita `TRT1` em `PROCESSOS_RJ_DJEN` (decisão de 20/12/2026; contexto e ponto jurídico em docs/JURIDICO.md, item 15). Assim a certidão positiva do TRT1 deixa de ser só "tem ação": a lista vem pelo nome, com a ressalva de homônimo.
- **Limite do DJEN:** 20 requisições por janela, por IP. Sem nova tentativa automática nem troca de IP; 429 vira `limite_fornecedor` só naquele tribunal.
- **Falha parcial:** cada parte aparece em `cobertura`; só quando todas falham a fonte inteira falha. Só o código 612 conta como "nenhum processo": um 200 sem a lista esperada vira `resposta_invalida` (cobrada), nunca um falso "nada consta".
- **Comprovantes:** o link vem da resposta da Infosimples e é baixado só por HTTPS, nunca da própria máquina ou de rede interna, conferindo cada redirecionamento.

#### Falha conhecida: busca por CPF deixou processos de fora (teste real, 20/12/2026)

Num teste com titular autorizado e processos conhecidos no RJ, repetido de ponta a ponta pela API (R$ 0,78, 14 s; andamentos pelo DataJud em seguida):

| Onde estava o processo | Pelo CPF (Infosimples) | Pelo nome (DJEN) |
|---|---|---|
| TRF2, juizado especial federal, numeração de eproc, já com baixa definitiva (o DataJud informa o sistema como "Projudi") | **não achou** (`tribunal/trf2/processo-eproc` devolveu 612) | achou |
| TJRJ no PJe (juizados especiais cíveis) | não achou (esperado: o serviço só cobre o eproc do TJRJ) | achou |
| TJRJ, processo mais antigo citado pelo titular | não achou | não achou (provável: sem publicação no DJEN desde 2024; não verificado) |

- **Consequência:** "nenhum processo" pelo CPF **não** significa que não exista processo. Por isso a configuração recomendada é `PROCESSOS_RJ_DJEN=TJRJ,TRF2,TRE-RJ,TRT1` (no código o padrão é vazio).
- **Hipóteses para o TRF2, não verificadas:** a consulta pública por CPF não lista processos baixados; os do juizado especial federal ficam em outra base; ou o CPF da parte autora não aparece nesses processos.
- **A busca própria não substitui uma base histórica:** processo antigo sem publicação recente não aparece por nenhum dos dois meios.

#### Serviços da Infosimples testados e não integrados (20/12/2026)

| Serviço | O que seria | Resultado do teste real |
|---|---|---|
| `tribunal/tjrj/processo` | consulta processual antiga do TJRJ por CPF (acervo fora do eproc) | recusado (607): exige `origem` e `comarca_regional`; não busca no estado inteiro de uma vez, e a documentação não lista os valores aceitos |
| `tribunal/trf2/processo` | Balcão Jus do TRF2 por CPF | estourou o tempo (605, 85 s) |
| `tribunal/trf2/certidao` | certidão de distribuição cível e criminal do TRF2, lista processos quando positiva | exige `birthdate`; não testado por falta da data. Candidato mais promissor para fechar a lacuna do TRF2: precisa de um teste com nascimento |

Outros do catálogo (não testados) que cabem numa análise de credor: `receita-federal/pgfn/devedores` (valor da dívida ativa da União), `pge/rj/divida-ativa` (dívida ativa do Estado do RJ), `cnj/mandados-prisao`, `cnj/seeu/processos`, `tribunal/stj/certidao-negativa`. **Não existem** no catálogo: protesto em cartório (CENPROT/IEPTB), birôs de crédito (Serasa, SPC, Boa Vista), PJe do TJRJ por CPF, CADIN federal.

**Pergunta para o suporte da Infosimples** (texto pronto): "Usamos `tribunal/trf2/processo-eproc` por CPF e recebemos 612 para um titular que tem processo no TRF2 (juizado especial federal, numeração 5xxxxxx-xx.2023.4.02.5101, com baixa definitiva em 2025). A consulta por CPF cobre processos baixados e os dos juizados especiais federais? Se não, qual serviço cobre (`tribunal/trf2/processo`, `tribunal/trf2/certidao`)? E no `tribunal/tjrj/processo`, quais valores `origem` e `comarca_regional` aceitam, e há como buscar em todas as comarcas de uma vez?"

### Escavador (judicial)

- **Busca:** `GET /api/v2/envolvido/processos?cpf_cnpj=<cpf>&limit=100`, seguindo `links.next` até `ESCAVADOR_MAX_PAGINAS` (padrão 10, ou seja, até 1.000 processos). Se parar antes do fim, sai `completo: false` e o alerta de cobertura parcial.
- **Polo:** vem do envolvido cujo CPF é o do titular (ATIVO vira Autor, PASSIVO vira Réu). Se o titular só foi achado pelo nome, o processo sai com `identificadoPor: "nome"` e vai para revisão como possível homônimo.
- **Segurança:** o token só é enviado ao servidor configurado. Um `links.next` apontando para outro domínio interrompe a consulta.
- **Erros:** 402 (`sem_saldo`) e 401 (`credencial_recusada`) viram erros próprios. 404 (envolvido não encontrado) vira lista vazia e completa.
- **Custo:** o valor do cabeçalho `Creditos-Utilizados` de cada página é somado e aparece em `GET /v1/metricas` como `custo_informado_centavos`.

## O que conferir em cada fonte (itens do roteiro)

Antes de ligar cada fornecedor:

1. **Cadastro (Serpro ou o relatório financeiro).** Verificar se o relatório financeiro já traz nome, nascimento e situação na Receita. Se trouxer, a fonte `cadastro` pode usar o mesmo fornecedor e o custo de uma chamada a menos. Se não, cotar o Serpro (Consulta CPF).
2. **Financeiro (Serasa).** Confirmar que cada registro vem com empresa credora, valor, data e **identificador único**. Sem identificador, a duplicidade é checada por credor, data e valor, e sai o alerta `sem_identificador`. Valor ausente vai como `valorCentavos: null`: entra na lista e fica fora do total, que sai marcado como parcial.
3. **Judicial (Escavador ou similar).** Buscar por CPF, **percorrer todas as páginas** e informar `completo: false` se parar antes. Mandar `numeroCnj`, `polo` e `parteNome`: quando o nome da parte difere do cadastro, o processo é marcado para revisão como possível homônimo.
4. **Criminal.** Só ligar com fornecedor autorizado e abrangência conhecida, que vai em `abrangencia` (ex.: "Justiça Federal – PF", "TJ-SP"). Sem integração aprovada, a fonte fica `desativada` e o resultado mostra `sem_integracao`. Mandar o PDF da certidão em `documentos`.

Perguntas para o contrato de cada fornecedor (alimentam `docs/precos.modelo.json` e `npm run custos`):
- preço por chamada;
- franquia;
- mínimo mensal;
- se a paginação conta como chamadas extras;
- se tentativa sem resultado é cobrada;
- se o fornecedor aceita chave de idempotência (se não aceitar, uma repetição após queda pode ser cobrada de novo).

Um fornecedor que recebe CPF age como **operador** de dados pessoais: o contrato precisa tratar disso (ver `JURIDICO.md`).

## Testando um módulo novo

Copie o padrão de `test/api.test.js`: suba um servidor HTTP falso que responda como o fornecedor e confira tradução, paginação, tempo limite e documentos sem gastar créditos.

## Busca pelo nome no país inteiro (20/12/2026)

O diário nacional (DJEN) aceita a busca por `nomeParte` **sem** `siglaTribunal`: conferido na API real, uma consulta devolveu publicações de dois tribunais. `PROCESSOS_RJ_DJEN=BRASIL` usa isso: uma requisição por grafia do nome cobre todos os tribunais que publicam no diário, em vez de uma por tribunal (o limite é de 20 requisições por janela). O que isso **não** dá: processo sem publicação no diário (sistemas antigos, processos anteriores à adesão do tribunal, segredo de justiça) e processos em que o nome da parte está grafado de outro jeito. A busca pelo CPF continua restrita aos tribunais que a Infosimples atende (TJRJ e TRF2 eproc). As siglas do diário não são as do DataJud (conferido na API real: a Justiça Eleitoral do DF aparece como `TRE-DF` no diário e `TRE-DFT` no DataJud). O campo `tribunal` é sempre o do número do processo; o polo vem da publicação mais recente do tribunal do número, depois de outro tribunal não superior, e só por último de tribunal superior (em recurso o polo pode vir invertido). Com lista de tribunais em vez de `BRASIL`, o máximo são 8 (duas grafias × 8 = 16 requisições, dentro da janela de 20).

## Fontes que ainda faltam (pesquisa de 20/12/2026)

Levantamento em documentação e páginas públicas, sem criar contas nem testar com CPF. "Não verificado" = a página não abriu ou a informação não é publicada.

**Integrado depois da pesquisa (opcional, desligado por padrão):**

| O quê | Como ligar | Custo | Situação |
|---|---|---|---|
| Dívida ativa do Estado do RJ (PGE-RJ), Infosimples `pge/rj/divida-ativa` | `DIVIDAS_PGE_RJ=ativado` | ~R$ 0,28 | Testado com resposta "nada encontrado" (612). Num teste real com a opção ligada (20/12/2026) o serviço estourou o limite de 60 s e a parte saiu como falha, com alerta `consulta_parcial`; as outras duas partes responderam. Recomendado `TEMPO_LIMITE_MS_DIVIDAS=90000` com esta opção. Com 90 s, um segundo teste real no mesmo dia respondeu "não consta" dentro do prazo. **O formato da resposta positiva ainda não foi visto**: o código guarda a quantidade de registros e o comprovante, e soma valores só se vierem em campo previsível. A descrição do serviço fala em débitos de veículo; não está claro se a busca por CPF cobre todos os débitos |
| Improbidade e inelegibilidade (CNIA/CNJ), Infosimples `cnj/improbidade` | `CNIA` em `PROCESSOS_RJ_CPF` | ~R$ 0,26 | Testado com certidão negativa real; formato conferido |
| Sanções do TCU: inabilitados, licitantes inidôneos, contas julgadas irregulares e contas irregulares com implicação eleitoral | `TCU` em `PROCESSOS_RJ_CPF` | grátis, sem chave | Webservice oficial (`certidoes.apps.tcu.gov.br/api/publico/responsaveis-*`, `POST` com `{"cpf"}`). Testado na fonte real: "nada consta" em 0,6 s; um CPF que consta na lista pública respondeu com e sem pontuação. **Cuidado embutido no código:** sem filtro reconhecido o serviço devolve a lista inteira; qualquer registro de outro CPF na resposta faz a consulta falhar em vez de virar "consta". Pode ficar fora do ar das 20h às 21h. Os termos de uso do TCU vedam reprodução para fins comerciais sem permissão (ver JURIDICO, item 18) |

**Testado e não integrado:** mandados de prisão (BNMP), Infosimples `cnj/mandados-prisao`: estourou o tempo (605) na única tentativa, sem cobrança. É dado criminal: integrar depende também de o termo cobrir.

**Lacunas que continuam:**

| Lacuna | O que existe | Custo | Ressalva |
|---|---|---|---|
| **Protestos em cartório** | Sem API oficial do CENPROT; a Infosimples descontinuou. Via verificada: Direct Data (diz-se homologada pelo CENPROT; não confirmado no IEPTB) | R$ 1,51 a R$ 6,10 por consulta, pré-pago | Outro fornecedor e outro contrato |
| **Negativações (birôs)** | Nenhum birô publica preço de API. Revenda pela Direct Data: Quod Score R$ 1,98; Quod negativações R$ 2,38; Boa Vista PF R$ 11,18 | por consulta | O revendedor exige finalidade legítima (concessão de crédito); regras de cadastro positivo não verificadas |
| **Dívidas bancárias (SCR/Registrato)** | Só o próprio titular acessa; não há API para terceiro | grátis para o titular | Caminho prático: o titular emite o relatório e anexa |
| **Sanções federais (CEIS, CNEP, CEAF, PEP)** | API oficial do Portal da Transparência (CGU): `GET /api-de-dados/pessoa-fisica?cpf=` (indicadores sim/não, inclusive `sancionadoCEIS/CNEP/CEAF`), `/ceis`, `/cnep`, `/ceaf`, `/peps`; cabeçalho `chave-api-dados` | grátis; a chave exige login gov.br prata/ouro (ou CPF e senha com duas etapas) e chega por e-mail; 400 requisições por minuto | **Depende de o dono da conta gov.br pedir a chave.** Sem chave só se obtém 401: o formato real da resposta e se o CPF vem mascarado não foram verificados |
| **Sócio de empresas** | Base aberta do CNPJ (Receita): nome + CPF mascarado. API Minha Receita aceita o CPF mascarado | grátis | Homônimo residual; enviar os dígitos do meio a terceiro ainda é dado pessoal |
| **Dívida ativa da União por nome** | CSV trimestral da PGFN, com CPF mascarado | grátis, carga local | Já coberto por CPF pela Infosimples |
| **Dívida ativa do Município do Rio** | Só formulário com reCAPTCHA e prazo de 10 dias | — | Não automatizável |

**Outros serviços da Infosimples para pessoa física que não usamos** (R$ 0,22 a R$ 0,32 cada): `tribunal/trf2/certidao` (exige nascimento), `tribunal/trf/cert-unificada`, `cnj/seeu/processos` (execução penal), `tribunal/stj/certidao-negativa`, `mpf/certidao-negativa`, `mpt/rj/cnf`, `tribunal/tse/situacao`, `sit/trabalho-escravo`, `cvm/processo-administrativo`, `ofac/sancoes`, `bcb/valores-receber`. A franquia mínima da Infosimples é de R$ 100 por mês por conta.

**Ordem sugerida para as próximas integrações:** (1) Portal da Transparência, grátis e oficial, quando houver a chave; (2) protestos pela Direct Data, a maior lacuna para crédito, depois de confirmar a homologação; (3) sócio de empresas pela base da Receita. O TCU já foi integrado.

