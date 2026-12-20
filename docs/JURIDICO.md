# Pontos para revisão jurídica

Este documento lista as decisões que o sistema **não toma sozinho** e mostra onde cada uma já é aplicada. Os prazos e textos abaixo são valores de partida configuráveis, não recomendações.

## Já aplicado pelo sistema

| Controle | Como funciona |
|---|---|
| Consulta só com autorização | Toda análise exige uma autorização registrada, dentro da validade, não revogada, cujo escopo cubra cada fonte pedida. Pedido fora do escopo é recusado e fica na auditoria. |
| Prova da autorização | O termo assinado é guardado cifrado, com SHA-256, data de concessão, validade, finalidade e quem registrou. |
| Minimização | Ao fornecedor vão CPF e nome; nascimento, nome da mãe e UF de nascimento só para as fontes que identificam a pessoa por eles (cadastro e criminal). Ao DJEN (CNJ) vai **só o nome** (o do termo e, se diferente, o da Receita), nunca o CPF; ao DataJud (CNJ) vão só números de processo. Do DJEN ficam apenas processos em que uma parte tem o nome do titular; na busca pelo nome, o texto das publicações e os demais nomes são descartados. Só com `PUBLICACOES_DJEN=ativado` o texto das últimas intimações e as partes de cada processo do titular são guardados (item 14). Listagens mostram CPF mascarado. |
| Segurança | CPF, nomes, resultados, documentos e notas de revisão cifrados (AES-256-GCM). Busca e auditoria usam HMAC do CPF. Banco com permissão só do dono do processo. |
| Revisão humana | Toda análise nasce `pendente`. A revisão (`conferida` ou `contestada`, com nota) precisa ser feita por pessoa diferente de quem executou. O sistema não toma decisão sobre ninguém. |
| Avisos ao revisor | Total parcial, duplicidade, homônimo, cobertura incompleta, falha de fonte, e o lembrete de que processo não comprova condenação. |
| Acesso do titular | `POST /v1/titulares/acesso` devolve tudo o que existe sobre o CPF. |
| Eliminação | `POST /v1/titulares/eliminacao` apaga tudo do CPF (autorizações, análises, documentos, processos monitorados). O SQLite sobrescreve as páginas liberadas (`secure_delete`) e o arquivo de log é truncado; isso **não garante** apagamento físico em SSD, snapshots ou cópias de segurança, que têm prazo próprio (`BACKUP_MANTER_DIAS`, nunca maior que a retenção das análises). |
| Revogação | Bloqueia novas consultas na hora, inclusive andamentos e monitoramento; uma análise que estava em curso no momento da revogação é descartada sem gravar.  Exige decidir, a cada caso, se os resultados já obtidos são eliminados (`eliminarAnalises`). |
| Retenção | Expurgo automático a cada hora, pelos prazos abaixo. |
| Auditoria | Registra quem fez o quê e quando, inclusive leituras e downloads, sem CPF e sem número de processo (só HMAC). |
| Monitoramento | Acompanha andamentos só enquanto a autorização vale e cobre `judicial`; vencida ou revogada, é encerrado (pela verificação ou pelo expurgo horário). Número do processo e andamentos ficam cifrados. |
| Teto de consultas | No máximo `MAX_ANALISES_POR_AUTORIZACAO_DIA` (padrão 10) análises novas por autorização em 24 h. |

## Decisões em aberto

1. **Base legal e finalidade** de cada consulta, principalmente a criminal. O sistema guarda o texto da finalidade de cada termo, mas não o avalia.
2. **Modelo do termo de autorização:** o que ele precisa conter para cobrir cada fonte (`cadastro`, `criminal`, `financeiro`, `judicial`, `dividas`, esta última para dívida ativa da União/FGTS e débitos trabalhistas) e por quanto tempo vale. O sistema não traz modelo de termo.
3. **Prazos de retenção** (arquivo `.env`):
   - `RETENCAO_ANALISE_DIAS=30`: resultados e documentos obtidos;
   - `RETENCAO_AUTORIZACAO_DIAS=1825`: termo e registro da autorização, contados do fim da validade ou da revogação;
   - `RETENCAO_AUDITORIA_DIAS=1825`: trilha de auditoria.
4. **Revogação:** quando a pessoa revoga, os resultados já obtidos são eliminados ou mantidos? Hoje o sistema obriga a escolher em cada revogação.
5. **Correção de dados:** os dados vêm das fontes e não são alterados aqui. Divergência apontada pelo titular hoje vira revisão `contestada`, com nota. Definir se isso basta ou se é preciso outro fluxo, como repetir a consulta ou orientar o titular a procurar a fonte.
6. **Quem pode fazer o quê:** o serviço não tem perfis de usuário. O sistema que chama a API precisa limitar quem elimina dados, quem revisa e quem lê a auditoria.
7. **Contratos com fornecedores**, que recebem CPF como operadores: confidencialidade, segurança, subcontratação, prazo de guarda do lado deles e aviso de incidente.
8. **Encarregado (DPO) e resposta a incidente:** quem é o contato e qual o procedimento se uma chave ou o banco vazar. As chaves `CHAVE_CIFRA` e `CHAVE_HMAC` ficam fora do banco e precisam de cópia de segurança separada.
9. **Uso do resultado:** o relatório serve de apoio a uma decisão humana. Registrar como o resultado pode e não pode ser usado, e o que acontece quando um dado é contestado.
10. **Processos achados só pelo nome (possível homônimo):** ficam guardados cifrados pelo prazo das análises, marcados para conferência, e seus andamentos são consultados no DataJud. Podem ser de outra pessoa com o mesmo nome. Definir se o prazo deve ser menor ou se devem ser descartados depois da revisão.
11. **Processos criminais encerrados:** a Resolução CNJ 121/2010 (art. 4º, § 1º, I) restringe a consulta pública deles ao número do processo. O DJEN não informa se um processo criminal terminou; hoje a separação fica com a revisão humana.
12. **Auditoria depois da eliminação:** a trilha mantém, pelo prazo da auditoria, o HMAC do CPF e quais fontes foram consultadas (inclusive `criminal`). Quem tiver a `CHAVE_HMAC` e um CPF candidato consegue confirmar que a pessoa foi analisada. É o registro que comprova a eliminação; definir se o prazo é adequado.
13. **`idOperacao` e `X-Operador`** são definidos pelo sistema de origem e ficam em claro (banco e log): não podem conter CPF nem nome do titular.
14. **Texto das publicações (`PUBLICACOES_DJEN`, desligado por padrão):** ligado, o sistema guarda cifrado, pelo prazo das análises, o texto das últimas intimações de cada processo do titular e os nomes das partes. São dados públicos do diário oficial, mas incluem **nomes de terceiros** (a outra parte) e o teor de decisões; para processos achados só pelo nome, podem ser de um homônimo (item 10). Definir se a finalidade do termo cobre guardar esse teor e se o prazo é adequado.
15. **Justiça do Trabalho pelo nome (decidido em 20/12/2026):** a Resolução CNJ 121/2010 (art. 4º, § 1º, II) restringe a consulta pública dos tribunais do trabalho a número, advogado e OAB, para evitar listas de trabalhadores que processaram empregadores. O DJEN, sistema do próprio CNJ, responde a busca pelo nome também no TRT1, e o módulo aceita o TRT1 em `PROCESSOS_RJ_DJEN`. A recusa que existia no código foi retirada por decisão dos responsáveis pelo projeto: a finalidade é conhecer a situação de um credor, com termo do titular, não seleção de pessoal. **Ponto a confirmar pelo jurídico:** se essa leitura da resolução se sustenta e se o termo de autorização deve mencionar expressamente a Justiça do Trabalho. Para desligar, basta tirar `TRT1` de `PROCESSOS_RJ_DJEN`; a certidão (tem ou não tem ação) continua.
16. **Homônimos (implementado em 20/12/2026; liga-se ao item 10):** processos achados só pelo nome agora recebem sinais de identidade (CPF do titular no texto das publicações, advogado em comum com processo confirmado, CPF de outra pessoa junto do nome) e uma decisão por processo na revisão. O processo marcado como homônimo é **apagado na hora**, com as publicações e o monitoramento; na auditoria fica só o HMAC do número. Pontos a decidir: (a) se "CPF completo do titular no texto" basta para confirmar sem conferência humana, como está hoje; (b) prazo máximo para um processo ficar sem decisão de identidade (hoje segue o prazo da análise, item 10); (c) os nomes e OABs dos advogados intimados ficam guardados, cifrados, junto do processo, para a comparação. A decisão não pode ser de quem executou a análise, porque descartar um processo muda o resultado.
17. **Processos declarados pelo titular (campo opcional `processosDeclarados`, 20/12/2026):** o sistema aceita, no registro da autorização, os números de processo que o titular declarar. Isso confirma a identidade sem depender de busca, cobre processos que nenhuma fonte acha (segredo de justiça à parte) e destaca o que aparecer fora da lista. Para usar, o **termo de autorização precisa ter o campo de declaração**; definir a redação e se a omissão de um processo tem consequência. Sem o campo preenchido, nada muda.

## Limitações técnicas conhecidas (revisão de 20/12/2026)

- **Dados do consentimento não são autenticados no banco:** escopos, datas e a marca de revogação ficam em colunas em claro. Quem conseguir **escrever** no arquivo do banco, mesmo sem as chaves, poderia reativar uma autorização revogada ou ampliar o escopo. Proteção hoje: permissão do arquivo só para o dono do processo. Correção possível: selo HMAC por linha.
- **`X-Operador` é declarado por quem chama:** com uma única chave de API, a regra "revisor diferente do executor" depende de o sistema de origem informar o usuário certo (item 6).
- **Sem troca de chave de cifra em funcionamento:** os dados não levam identificador da chave; trocar `CHAVE_CIFRA` exige recifrar o banco.

