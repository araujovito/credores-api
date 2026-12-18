# Como ligar um fornecedor real

Cada fonte (`cadastro`, `criminal`, `financeiro`, `judicial`) é ligada por variável de ambiente:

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

## O que conferir em cada fonte (itens do roteiro)

Nenhum fornecedor real foi ligado: isso depende de contrato, credencial e documentação de cada um. Para cada um, antes de escrever o módulo:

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
