import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { diagram, displayOrder, move, needsNote, isolated, figureBounds, rasterSize } from './src/graphLayout.ts'
import { choices, dependency, expression, relationError, relationWarnings } from './src/relations.ts'
import { adopt, startCandidate } from './src/adjudication.ts'

const graph = JSON.parse(readFileSync(new URL('../../docs/contracts/annotation-graph.example.json', import.meta.url)))

test('跨类型反对和同一需复核，细分差异及反对支持节点不误报', () => {
  const spans = ['GM-L','GM-O','SF'].map((label,i)=>({id:String(i),label}))
  const relations = [
    {type:'I',args:['0','1']},{type:'A',args:['2','0']},{type:'I',args:['1','2']},
    {type:'S',id:'s',args:['0','1']},{type:'A',args:['2','s']},
  ]
  const messages = relationWarnings({spans,relations})
  assert.equal(messages.length,2)
  assert.match(messages[0],/R2 · 跨类型反对/)
  assert.match(messages[1],/R3 · 跨类型同一/)
})

test('布局和显示编号不改语义，支持、反对、组合与匹配按参数方向绘制', () => {
  const before = structuredClone(graph)
  const id = graph.spans[0].id
  const order = displayOrder(graph, {}).reverse()
  const layout = move({ order }, id, { x: 100, y: 150 })
  const view = diagram(graph, layout, '')
  assert.equal(view.nodes.length, 23)
  assert.equal(view.wires.length, 20)
  assert.equal(view.wires.filter(w => w.attack).length, 1)
  assert.equal(view.nodes.find(n => n.id === id).x, 100)
  assert.equal(view.nodes.find(n => n.id === id).label, 'P13')
  assert.equal(needsNote(graph), true)
  assert.deepEqual(isolated(graph).map(s => s.id), [graph.spans[0].id])
  assert.deepEqual(graph, before)
})

test('同一合框，单元视图保留跨单元引用，推理回路可显示', () => {
  const [a,b,c] = graph.spans
  const unit_id = graph.units[0].id
  const pair = { id: 'pair', type: 'I', args: [a.id, b.id], unit_id }
  const link = { id: 'link', type: 'S', args: [b.id, c.id], unit_id }
  const reverse = { id: 'back', type: 'S', args: [c.id, b.id], unit_id }
  const spans = [a,b,{...c,unit_id:graph.units[1].id}]
  const view = diagram({ ...graph,spans,relations: [pair,link,reverse] }, {}, unit_id)
  assert.equal(view.nodes.find(n => n.id === 'pair').label, 'P1/P2')
  assert.equal(view.nodes.find(n => n.id === c.id).external, true)
  assert.equal(view.cycle,true)
})

const [joint,match,support] = graph.relations
const [one,two,,four,five] = graph.spans

test('T08 跨版按区间重写引用，复用已有组合，采纳不改变原稿', () => {
  const source = structuredClone(graph)
  const value = startCandidate({ ...graph, relations:[joint] })
  const old = value.graph.relations[0].id
  const ids = new Map(graph.spans.map(s => [s.id,crypto.randomUUID()]))
  value.graph.spans.forEach(s => { s.id = ids.get(s.id) })
  value.graph.relations[0].args = joint.args.map(id => ids.get(id)).reverse()
  const result = adopt(value,graph,support.id)
  const [j,m,s] = result.graph.relations
  assert.equal(j.id,old)
  assert.deepEqual(m.args,[j.id,ids.get(two.id)])
  assert.deepEqual(s.args,[m.id,ids.get(graph.spans[5].id)])
  assert.ok(result.graph.relations.every(r => !graph.relations.some(x => x.id === r.id)))
  assert.deepEqual(adopt(result,graph,support.id),result)
  assert.equal(value.graph.relations.length,1)
  assert.deepEqual(source,graph)
})

test('采纳中途缺失、区间歧义、已改非命题均不留部分关系', () => {
  const value = startCandidate({ ...graph, relations:[] })
  const spans = value.graph.spans
  spans[1].kind = 'non_proposition'
  assert.throws(() => adopt(value,graph,support.id),/不是命题/)
  spans[1] = spans[0]
  assert.throws(() => adopt(value,graph,support.id),/无法唯一定位/)
  spans.splice(0,2)
  assert.throws(() => adopt(value,graph,support.id),/无法唯一定位/)
  assert.throws(() => adopt(value,graph,'missing'),/缺少来源/)
  assert.equal(value.graph.relations.length,0)
})

test('表 10 的每个关系均可逐步建立，嵌套结构通过 ID 引用', () => {
  const current = { ...graph, relations: [] }
  for (const edge of graph.relations) {
    assert.equal(relationError(current,edge), '')
    current.relations.push(edge)
  }
  const index = choices(graph)
  assert.equal(expression(support.id,index), 'S(M(J(P4,P5),P2),P6)')
  assert.equal(expression(graph.relations[6].id,index), 'S(M(J(P8,P6),P3),P9)')
  assert.match(dependency(graph,joint.id), /R2/)
})

test('组合顺序互换仍重复，支持方向不同可以并存，同一组通过末位引用', () => {
  const build = (type,...args) => ({ ...joint,type,args:args.map(x => x.id) })
  assert.match(relationError(graph,build('J',five,four)),/重复/)
  assert.match(relationError(graph,build('M',two,four)),/方向/)
  const current = { ...graph,relations:[build('I',one,two)] }
  assert.match(relationError(current,build('S',one,five)),/序号最大/)
  assert.equal(relationError(current,build('S',two,five)),'')
  current.relations.push({ ...build('S',two,five),id:match.id })
  assert.equal(relationError(current,build('S',five,two)),'')
})

test('定稿图示按可见节点留边，覆盖零坐标、远端坐标和整数像素限制', () => {
  assert.equal(figureBounds([]),null)
  assert.deepEqual(figureBounds([{ x:0,y:0 },{ x:100.2,y:100.1 }]),
    { viewBox:'-70 -54 241 209',width:241,height:209 })
  assert.deepEqual(figureBounds([{ x:2000000,y:2000000 }]),
    { viewBox:'1999930 1999946 140 108',width:140,height:108 })
  assert.deepEqual(rasterSize(100,200),{width:200,height:400})
  assert.deepEqual(rasterSize(2000000,2000000),{width:4000,height:4000})
  assert.deepEqual(rasterSize(2000000,108),{width:8192,height:1})
})

test('跨单元同一组在成员所属单元保留外部合框', () => {
  const [a,b] = graph.spans
  const unit_id = graph.units[1].id
  const pair = { id:'pair', type:'I', args:[a.id,b.id], unit_id:graph.units[0].id }
  const view = diagram({ ...graph,spans:[a,{...b,unit_id}],relations:[pair] },{},unit_id)
  assert.deepEqual(view.nodes.map(n => [n.label,n.external]),[['P1/P2',true]])
})
