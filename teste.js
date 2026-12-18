const test=require('node:test'), assert=require('node:assert/strict')
const {analisar,simuladores}=require('./consultas')
for(const [cenario,total] of [['normal',173149],['vazio',0],['falha',null]]){
 test(cenario,async()=>{
 const r=await analisar(simuladores(cenario))
 assert.equal(r.total,total)
 assert.equal(r.criminal===null,cenario==='falha')
 assert.deepEqual(r.judicial.map(x=>x[1]),cenario==='vazio'?[]:['Autor','Réu'])
 assert.equal(r.cadastro.situacao,'Regular')
 })
}
