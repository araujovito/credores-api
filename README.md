# Roteiro de análise de credores

Abra index.html no navegador. Selecione um cenário, execute a análise e use a impressão para salvar em PDF. Somente exemplos locais. Teste com node --test teste.js.

## 1. Prova de conceito implementada
Quatro consultas independentes, total em centavos, separação de autor e réu e relatório imprimível. A falha de uma consulta mantém os demais resultados. Os exemplos não medem cobertura real.

## 2. Aprovação e orçamento
Antes do piloto com dados pessoais, registrar com o jurídico finalidade, necessidade, base legal e retenção por consulta, especialmente a criminal. Definir acesso, correção de dados e revisão humana. Pedir preço por chamada, franquia, mínimo, paginação e cobrança de tentativas sem resultado. Comparar faturas para 30 e 50 análises com 240 e 400 créditos da Jusfy, incluindo mensalidade e excedentes.

## 3. Integrações em ambiente de testes
Criar servidor interno autenticado com segredos fora do navegador, controle de acesso por função e auditoria sem CPF em texto aberto. Substituir cada fornecedor simulado de consultas.js por uma chamada ao servidor. Usar identificador de operação para evitar cobrança duplicada e limitar o tempo de espera.
1. Verificar se o relatório financeiro já inclui nome, nascimento e situação atual da Receita. Caso contrário, cotar Serpro.
2. Validar na Serasa empresa credora, valor, data e identificador de cada registro. Somar apenas registros únicos com valor conhecido.
3. Avaliar Escavador por CPF, percorrer páginas, conferir identidade, número CNJ e polo. Marcar cobertura parcial e homônimos para revisão.
4. Validar fornecedor autorizado e abrangência da certidão criminal. Manter indisponível se não houver integração aprovada. Processo não comprova condenação.

## 4. Piloto
Conferir resultados com a Jusfy em amostra autorizada. Medir custo por relatório completo, divergências, fontes e datas. Testar indisponibilidade, duplicação, exclusão e permissões. Só liberar após revisão jurídica e técnica. Não tomar decisões automáticas sobre pessoas.
