import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname,'../..')

// 旧原型 A 版的边界、单元和关系，特别保留末尾未覆盖的句号。样例正文只维护一份。
function fixture() {
  const text = '本院认为，'+JSON.parse(readFileSync(join(root,'docs/contracts/document.example.json'))).text
  assert.equal(text.length,244)
  const ends = [5,20,39,82,100,110,131,152,169,185,200,216,232,243]
  const types = 'GM-L GM-L GM-L SM SF SM SF SF SM SF SF SM SM'.split(' ')
  const elements = types.map((type,i)=>({id:'P'+(i+1),type,text:text.slice(ends[i],ends[i+1]),
    char_span:{start:ends[i],end:ends[i+1]},argument_id:'A'+'1121112223333'[i]}))
  const links = ['J P4 P5','M R1 P2','S R2 P6','S P7 P8','J P8 P6','M R5 P3','S R6 P9','S P10 P12','A P11 P10','S P11 P13']
  const relations = links.map((link,i)=>{
    const [type,...args] = link.split(' ')
    return {id:'R'+(i+1),type,args,argument_id:'A'+'1112222333'[i]}
  })
  return {schema_version:'1.0',guide_version:'v1.2',elements,relations,
    document:{case_no:'原型样例',reasoning_text:text,reasoning_span:{s:0,e:244}}}
}

function migrationCases() {
  const old = fixture()
  const shifted = fixture()
  shifted.elements[0].char_span.start=0
  const mixed = fixture()
  mixed.elements[0].type='Non'
  mixed.elements[3].type='GM-C'
  mixed.elements[4].arg='A2'
  mixed.relations[0].id='BR1'
  mixed.relations[1].args[0]='BR1'
  mixed.relations.reverse()
  return {old,shifted,mixed}
}

// 直接运行只生成本地试迁材料。浏览器回归导入本模块时不写文件。
if (import.meta.main) {
  const local = join(root,'.local')
  mkdirSync(local,{recursive:true})
  const dir = mkdtempSync(join(local,'pilot-'))
  for (const [name,value] of Object.entries(migrationCases())) {
    writeFileSync(join(dir,name+'.json'),JSON.stringify(value),{flag:'wx'})
  }
  console.log(dir)
}

export async function checkLegacy(manager,page) {
  const pre = '/reimports/preflight'
  const guide = (await manager.get('/guides')).items.find(g=>g.version==='v1.2').guide_version_id
  const upload = value => ({name:'原型.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value))})
  const check = (value,choices={}) => manager.write(pre,{guide,file:upload(value),choices:JSON.stringify(choices)},200)
  const {old,shifted,mixed} = migrationCases()
  assert.match((await check(shifted)).items[0].reason,/切片/)
  const wrong = await check({...old,guide_version:'不存在'})
  assert.equal(wrong.id,null)
  const decisions = await check(mixed)
  assert.deepEqual(decisions.items.map(r=>r.source_id),['label:P1','label:P4','unit:P5'])
  assert.equal(decisions.id,null)
  const answers = {'label:P1':'IS','label:P4':'SM-C','unit:P5':'A1'}
  const ready = await check(mixed,answers)
  assert.ok(ready.id,JSON.stringify(ready))
  const [id] = await manager.write('/reimports/'+ready.id+'/commit',{digest:ready.digest},200)
  const sample = await manager.get('/reimports/'+id)
  assert.deepEqual(sample.provenance.choices,answers)
  assert.equal(sample.graph.spans[0].kind,'non_proposition')
  assert.equal(sample.graph.spans[3].label,'SM-C')
  assert.equal(sample.graph.relations[8].args[0],sample.provenance.id_map.BR1)
  mixed.relations[8].args[0]='absent'
  assert.equal((await check(mixed,answers)).items[0].status,'BLOCKED')
  await page.getByLabel('归档文件').setInputFiles(upload(old))
  await page.getByLabel(/同版指南/).selectOption(guide)
  await page.getByRole('button',{name:'开始预检'}).click()
  await page.getByText(/旧范围内有 2 处/).waitFor()
  await page.getByRole('button',{name:'确认导入新增样本'}).click()
  await page.getByRole('button',{name:'原型样例 · 查看样本'}).first().click()
  await page.getByText('原型样例 · 历史核对').waitFor()
  const rows = (await manager.get('/reimports')).items
  const saved = await manager.get('/reimports/'+rows.find(r=>r.title==='原型样例' && r.id!==id).id)
  assert.equal(saved.document.text,old.document.reasoning_text)
  assert.deepEqual(saved.provenance.uncovered,['[0, 5)','[243, 244)'])
  assert.equal(saved.graph.relations.length,10)
  assert.equal(saved.graph.units.length,3)
  assert.equal(saved.graph.spans.length,13)
  for (const [i,s] of saved.graph.spans.entries()) assert.equal(saved.document.text.slice(s.start,s.end),old.elements[i].text)
  assert.equal((await check(old)).items[0].status,'DUPLICATE')
  console.log('通过：T11 旧版 244 字原型、偏移、旧标签与单元复核、同版指南、BR 前向引用及来源回查')
}
