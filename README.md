# Credores — API de análise com autorização do titular

Serviço interno que reúne cinco fontes de consulta sobre um possível credor (cadastro/CPF, certidão criminal, negativações, processos judiciais e dívidas com a União e trabalhistas), obtém os documentos originais emitidos pelas fontes e entrega tudo por API ao sistema que já existe. Não tem tela nem login próprio: quem chama é o sistema de origem, com chave de API.

**Nenhuma consulta é feita sem autorização registrada do titular**, com o termo assinado, a validade e o escopo de fontes que ele cobre.

## Rodar

Requer Node.js 22.13 ou mais novo. **Não há dependências externas**: nada de `npm install`.

```bash
cp .env.exemplo .env
npm run chaves            # substitua no .env as três linhas vazias pelas geradas; entregue CHAVE_API ao sistema de origem
npm test                  # 105 testes, incluindo fluxo HTTP e todos os adaptadores
npm start
npm run analisar          # com o serviço no ar: termo -> análise -> relatório em dados/relatorios/
```

Para ver funcionando sem fornecedor real, ponha `MODO=demonstracao` no `.env` e apague (ou troque por `simulado`) as cinco linhas `FONTE_*`: as fontes passam a usar o simulador, que devolve dados fictícios e uma certidão em PDF. Os resultados saem com `"demonstracao": true`.

Em `MODO=producao` o simulador é recusado na partida. Fonte sem fornecedor ligado aparece como `sem_integracao`, nunca com dado inventado.

## Fluxo

```
sistema de origem                       credores                         fornecedores
      │  POST /v1/autorizacoes (termo)     │                                   │
      │──────────────────────────────────▶ │ cifra e guarda o termo            │
      │  POST /v1/analises (idOperacao)    │                                   │
      │──────────────────────────────────▶ │ confere validade e escopo         │
      │                                    │── consultas em paralelo ────────▶ │
      │                                    │   (tempo limite, Idempotency-Key) │
      │                                    │◀── dados + documentos ────────────│
      │ ◀── resultado, resumo e alertas ───│ valida, cifra, consolida          │
      │  GET …/documentos/{id}             │                                   │
      │──────────────────────────────────▶ │ devolve o PDF original + SHA-256  │
      │  POST …/revisao (outra pessoa)     │                                   │
      │──────────────────────────────────▶ │ conferida / contestada            │
```

Referência completa das rotas: [docs/API.md](docs/API.md).

## Decisões de projeto

- **Autorização como trava técnica.** Validade, revogação e escopo por fonte são conferidos a cada análise, não apenas registrados.
- **Dados cifrados no banco.** CPF, nomes, resultados, documentos e notas usam AES-256-GCM. Cada registro é amarrado ao seu id, então texto cifrado movido de linha não abre. Busca e auditoria usam HMAC do CPF. Um teste lê o arquivo do banco e confirma que o CPF não aparece em claro.
- **Sem cobrança duplicada.** O `idOperacao` torna a chamada repetível: repetir devolve a mesma análise sem chamar o fornecedor. A chave só é repassada ao fornecedor (`Idempotency-Key`) pelo adaptador genérico `http-padrao`; na Infosimples, repetir uma análise **interrompida** por queda gera nova cobrança.
- **Falha isolada e tempo limite.** Cada fonte tem tempo limite próprio. Uma fonte que cai vira `falha` com código, e as demais seguem.
- **Erros sem dado pessoal.** Mensagens de fornecedor podem conter CPF, então só o código do erro é guardado e registrado em log.
- **Contrato de fornecedor validado.** Resposta fora do formato vira falha, não dado.
- **Revisão humana obrigatória e separada.** Quem executou não revisa. O sistema aponta o que conferir e não conclui nada sobre a pessoa.
- **Sem dependências.** `node:http`, `node:sqlite` e `node:crypto` bastam. Nenhum pacote de terceiros tem acesso aos dados.

## Estrutura

```
src/
  index.js            partida, expurgo horário, encerramento
  config.js           variáveis de ambiente (falha na partida se algo estiver errado)
  servidor.js         HTTP: autenticação, rotas, limites, downloads
  servico.js          regras: autorização, análise, documentos, revisão, titular, expurgo, métricas, monitoramento
  consolidar.js       totais, polos, homônimos e alertas de revisão
  identidade.js       sinais de que um processo achado pelo nome é (ou não é) do titular
  relatorio.js        a análise em uma página HTML, para quem revisa
  banco.js            esquema SQLite
  cripto.js           cifra, HMAC, chave de API
  cpf.js              validação e máscara
  datajud.js          DataJud (CNJ): processo pelo número CNJ, grátis, sem as partes
  djen.js             DJEN (CNJ): processos pelo nome da parte, grátis, sem CPF; aceita os tribunais configurados, inclusive TRT (JURIDICO item 15)
  fornecedores/       contrato, base HTTP, Infosimples, processos-rj, Serpro, Escavador, genérico e simulador
scripts/              gerar chaves, análise pelo terminal, calcular custos, backup, dashboard, teste da certidão
ops/                  unidades systemd (serviço e backup diário)
docs/                 API, fornecedores, pontos jurídicos, custos, roteiro dos processos, piloto, modelo de preços
test/                 node:test
```

## Situação do roteiro

| Etapa | Situação |
|---|---|
| 1. Prova de conceito | Substituída por este serviço. Os cenários do protótipo viraram o simulador. |
| 2. Aprovação e orçamento | Preços públicos levantados em [docs/CUSTOS.md](docs/CUSTOS.md). Pontos para a revisão jurídica em [docs/JURIDICO.md](docs/JURIDICO.md). A comparação de custos com a Jusfy roda com `npm run custos precos.json` depois de preencher as cotações em [docs/precos.modelo.json](docs/precos.modelo.json). |
| 3. Integrações | Servidor, segurança, idempotência, tempo limite e auditoria prontos e testados. **Em uso com dado real, pela Infosimples:** cadastro (Receita/CPF), certidão criminal da PF e dívidas (PGFN + CNDT), a R$ 1,10 por análise sem a fonte judicial (≈ R$ 1,88 com `processos-rj`; ≈ R$ 2,42 com CNIA e dívida ativa do RJ). Escavador (processos) está pronto e espera credencial. **Busca de processos própria (RJ)** pronta: `FONTE_JUDICIAL=processos-rj` acha processos pelo CPF (TJRJ, TRF2, certidão do TRT1, ≈ R$ 0,78) e, opcionalmente, pelo nome no DJEN (`PROCESSOS_RJ_DJEN`, vazio por padrão; grátis); **DataJud** (CNJ, grátis) mostra andamentos pelo número (`GET /v1/processos/{numero}`) e acompanha os processos do titular (`/v1/monitoramento`). Depois da análise, o DataJud informa em segundo plano se cada processo está ativo ou encerrado e o assunto; com `PUBLICACOES_DJEN=ativado`, o DJEN acrescenta as partes e o texto das últimas decisões publicadas. Testado de ponta a ponta com dado real em 20/12/2026: o DJEN achou processos que a busca por CPF não achou (ver "Falha conhecida" em docs/FORNECEDORES.md). Falta ver uma resposta real da Infosimples **com** processos. Roteiro e dimensionamento em [docs/ROTEIRO-PROCESSOS.md](docs/ROTEIRO-PROCESSOS.md). Serpro fica como alternativa de cadastro. Negativação (Serasa) não existe na Infosimples e depende de contrato. Ver [docs/FORNECEDORES.md](docs/FORNECEDORES.md). |
| 3b. Consulta processual sem serviço pago | **Busca pelo nome em todos os tribunais do diário nacional** numa consulta só (`PROCESSOS_RJ_DJEN=BRASIL`, grátis); **resumo em texto de cada processo** com desfecho estimado e o trecho da decisão (os autos não são baixados nem guardados); **panorama** dos processos no topo do relatório; conferência de identidade para homônimos; acompanhamento com **aviso assinado** ao sistema de origem (`AVISO_URL`); listas do TCU e cadastro de improbidade do CNJ. Limites conhecidos em [docs/FORNECEDORES.md](docs/FORNECEDORES.md): a busca pelo CPF só cobre TJRJ e TRF2, e processo sem publicação no diário não aparece pelo nome. |
| 4. Piloto | Roteiro em [docs/PILOTO.md](docs/PILOTO.md). `GET /v1/metricas` mede chamadas, falhas, tempo e custo informado por fornecedor, além de análises conferidas e contestadas. |

## Operação

- O serviço escuta em `127.0.0.1` por padrão. Para outra máquina da rede chamar, ponha atrás de um proxy com HTTPS (o tráfego leva CPF) e ajuste `HOST`.
- Guarde cópia de `CHAVE_CIFRA` e `CHAVE_HMAC` fora do servidor: sem a primeira os dados ficam ilegíveis, e sem a segunda não dá para achar registros por CPF.
- **Manter no ar:** `ops/credores.service` é uma unidade systemd de usuário que sobe a API e a reinicia se cair (instruções no próprio arquivo).
- **Backup:** `npm run backup` faz uma cópia consistente do banco com o serviço no ar; `ops/credores-backup.timer` roda isso todo dia. A cópia só tem valor junto com as chaves (que não entram nela) e é apagada depois de `BACKUP_MANTER_DIAS` (padrão 7, nunca além da retenção das análises).
- Para trocar a chave de API sem deixar clientes sem acesso, ponha os dois hashes em `CHAVES_API_SHA256`, separados por vírgula, reinicie o serviço e, depois da troca nos clientes, remova o antigo e reinicie de novo.
