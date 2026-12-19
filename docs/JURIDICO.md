# Pontos para revisão jurídica

Este documento lista as decisões que o sistema **não toma sozinho** e mostra onde cada uma já é aplicada. Os prazos e textos abaixo são valores de partida configuráveis, não recomendações.

## Já aplicado pelo sistema

| Controle | Como funciona |
|---|---|
| Consulta só com autorização | Toda análise exige uma autorização registrada, dentro da validade, não revogada, cujo escopo cubra cada fonte pedida. Pedido fora do escopo é recusado e fica na auditoria. |
| Prova da autorização | O termo assinado é guardado cifrado, com SHA-256, data de concessão, validade, finalidade e quem registrou. |
| Minimização | Só vão ao fornecedor CPF, nome e, se informados, nascimento e nome da mãe. Listagens mostram CPF mascarado. |
| Segurança | CPF, nomes, resultados, documentos e notas de revisão cifrados (AES-256-GCM). Busca e auditoria usam HMAC do CPF. Banco com permissão só do dono do processo. |
| Revisão humana | Toda análise nasce `pendente`. A revisão (`conferida` ou `contestada`, com nota) precisa ser feita por pessoa diferente de quem executou. O sistema não toma decisão sobre ninguém. |
| Avisos ao revisor | Total parcial, duplicidade, homônimo, cobertura incompleta, falha de fonte, e o lembrete de que processo não comprova condenação. |
| Acesso do titular | `POST /v1/titulares/acesso` devolve tudo o que existe sobre o CPF. |
| Eliminação | `POST /v1/titulares/eliminacao` apaga tudo do CPF, com sobrescrita no SQLite (`secure_delete`). |
| Revogação | Bloqueia novas consultas na hora. Exige decidir, a cada caso, se os resultados já obtidos são eliminados (`eliminarAnalises`). |
| Retenção | Expurgo automático a cada hora, pelos prazos abaixo. |
| Auditoria | Registra quem fez o quê e quando, inclusive leituras e downloads, sem CPF. |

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
