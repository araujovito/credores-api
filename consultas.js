const exemplos = {
  cadastro: {nome:'Marina Exemplo', nascimento:'14/05/1987', situacao:'Regular'},
  criminal:'Nada consta na certidão federal simulada',
  financeiro:[['Banco Exemplo','03/04/2026',125050],['Loja Modelo','10/06/2026',48099]],
  judicial:[['DEMO-01','Autor','Cobrança','Em andamento'],['DEMO-02','Réu','Execução','Arquivado']]
}
function simuladores(cenario){
  return Object.fromEntries(Object.entries(exemplos).map(([chave,valor])=>[chave,async()=>{
    if(cenario==='falha' && ['criminal','financeiro'].includes(chave)) throw Error('Indisponível')
    return cenario==='vazio' && Array.isArray(valor) ? [] : valor
  }]))
}
async function analisar(fontes){
  const linhas=await Promise.all(Object.entries(fontes).map(async ([tipo,consultar])=>{
    try{return [tipo,await consultar()]}catch{return [tipo,null]}
  }))
  const dados=Object.fromEntries(linhas)
  dados.total=dados.financeiro?.reduce((s,item)=>s+item[2],0)??null
  return dados
}
if(typeof module!=='undefined') module.exports={analisar,simuladores}
