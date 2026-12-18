import assert from 'node:assert/strict'
import test from 'node:test'
import { acknowledge, openEditor, plan, quietPeriod, reconcile, retryDelay } from './src/draftSync.ts'
import { assign, compareLabels, incomplete, numbers } from './src/labels.ts'
import { replaceText } from './src/practiceEdit.ts'
import { createSegment } from './src/segments.ts'

const first = createSegment({ start: 5, end: 10 })
const last = createSegment({ start: 10, end: 18 })
const empty = {
  revision: 0, etag: null,
  graph: {
    schema_version: '2.0', offset_unit: 'utf16', document_version_id: 'document',
    guide_version_id: 'guide', spans: [], units: [], relations: [],
  },
  layout: { zoom: 1, position: { x: 1, y: 2 } },
}
const content = (base, spans) => ({ graph: { ...base.graph, spans }, layout: base.layout })
const saved = (revision, ...spans) => ({ ...content(empty, spans), revision, etag: '"draft-test-r' + revision + '"' })
const v1 = saved(1, first)

test('标签变更触发保存，重连按整份图核对。单独移动布局也需要保存', () => {
  const initial = saved(1, first, last)
  const labeled = assign(initial, 0, 'SF')
  const editor = { ...openEditor(initial), value: labeled, saveAt: 800 }
  assert.equal(plan(editor).at, 800)
  const next = { ...labeled, revision: 2, etag: 'v2' }
  assert.equal(reconcile(initial, labeled, next), 'confirmed')
  assert.equal(reconcile(initial, assign(labeled, 0, 'SM'), next), 'conflict')
  assert.equal(plan(acknowledge(editor, next)).modified, false)
  const moved = { ...labeled, layout: { zoom: 2 } }
  assert.equal(plan({ ...openEditor(next), value: moved }).modified, true)
})

test('命题与非命题独立编号，按稳定 ID 复核类别与基础类型', () => {
  const initial = saved(1, first, last)
  const one = assign(assign(initial, 0, 'GM'), 1, 'JD')
  const two = assign(assign(initial, 0, 'GM-L'), 1, 'SF')
  assert.equal(one.graph.spans.filter(incomplete).length, 1)
  assert.deepEqual(numbers(one.graph.spans), ['P1', 'N1'])
  assert.deepEqual(numbers(two.graph.spans), ['P1', 'P2'])
  const { exact, basic, kind } = compareLabels(one.graph.spans, [...two.graph.spans].reverse())
  assert.deepEqual([exact, basic, kind], [0, 1, 1])
  assert.equal(initial.graph.spans[0].kind, 'pending')
})

test('空稿无需创建，删除区间会排队，撤销到上次已确认内容后取消排队', () => {
  assert.equal(quietPeriod, 800)
  assert.equal(plan(openEditor(empty)).at, undefined)
  const remove = { ...openEditor(v1), value: empty, saveAt: 900 }
  assert.deepEqual(plan(remove), { modified: true, at: 900 })
  assert.equal(plan({ ...remove, value: content(empty, [{ ...first }]) }).at, undefined)
})

test('回执只推进基线，保留更新的区间、保存时刻和重做副本', () => {
  const local = { ...openEditor(empty, content(empty, [last])), value: content(empty, [first, last]), saveAt: 1500 }
  const next = acknowledge(local, v1)
  assert.equal(next.base, v1)
  assert.deepEqual(next.value.graph.spans, [first, last])
  assert.deepEqual(next.reference.graph.spans, [last])
  assert.equal(plan(next).at, 1500)
  const final = acknowledge(next, saved(2, first, last))
  assert.equal(final.reference, undefined)
  assert.equal(plan(final).modified, false)
})

test('在首存期间删空仍要核对，服务端若已首存则补存空稿', () => {
  const local = { ...openEditor(empty), saveAt: 1200 }
  assert.equal(plan(local, { sent: v1, retryAt: 2000 }).at, 2000)
  assert.equal(reconcile(empty, v1, v1), 'confirmed')
  assert.equal(plan(acknowledge(local, v1)).at, 1200)
  assert.equal(reconcile(empty, v1, null), 'unchanged')
})

test('重连先核对原版本，不能将消失的旧草稿当作首次保存', () => {
  assert.equal(reconcile(v1, undefined, v1), 'unchanged')
  assert.equal(reconcile(v1, content(v1, [last]), v1), 'unchanged')
  assert.equal(reconcile(v1, content(v1, [last]), null), 'conflict')
  assert.equal(reconcile(empty, undefined, v1), 'conflict')
  assert.equal(reconcile(v1, empty, saved(2)), 'confirmed')
})

test('只接受相邻修订的完整内容，区间 ID、范围、文书、指南和布局不同均暂停', () => {
  const next = saved(2, last)
  for (const other of [
    saved(3, last), saved(2, { ...last, id: first.id }), saved(2, { ...last, start: 11 }),
    { ...next, graph: { ...next.graph, document_version_id: 'other' } },
    { ...next, graph: { ...next.graph, guide_version_id: 'other' } },
    { ...next, layout: { ...next.layout, zoom: 2 } },
  ]) assert.equal(reconcile(v1, content(v1, [last]), other), 'conflict')
})

test('读回时对象键顺序不影响确认，列表顺序必须一致', () => {
  const next = saved(2, first, last)
  next.layout = { position: { y: 2, x: 1 }, zoom: 1 }
  assert.equal(reconcile(v1, content(v1, [first, last]), next), 'confirmed')
  assert.equal(reconcile(v1, content(v1, [last, first]), next), 'conflict')
})

test('重试间隔有上限，后续编辑不能绕过退避计时', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 100].map(retryDelay), [1000, 2000, 4000, 8000, 16000, 30000, 30000])
  const edit = { ...openEditor(v1), value: content(v1, [last]), saveAt: 800 }
  assert.equal(plan(edit, { retryAt: 2000 }).at, 2000)
  assert.equal(plan(edit, { retryAt: 0 }).at, 0)
})

test('个人副本只改文字也要保存，断线核对不能接受相同图的另一份文字', () => {
  const source = { ...saved(1), layout: {}, text: '甲🙂乙' }
  const draft = openEditor(source)
  assert.equal(draft.value.text, source.text)
  const sent = replaceText(draft.value, '甲🙃乙')
  assert.equal(plan({ ...draft, value: sent }).modified, true)
  assert.equal(reconcile(source, sent, { ...saved(2), layout: {}, text: '甲甲乙' }), 'conflict')
  assert.equal(reconcile(source, sent, { ...saved(2), layout: {}, text: sent.text }), 'confirmed')
})

test('副本改文保留稳定首尾 ID，移动后段，清除受影响的区间及失效关系', () => {
  const rows = [[0,1],[1,3],[3,4]].map(([start,end]) => createSegment({ start,end }))
  const original = { ...saved(1,...rows), text:'甲🙂乙' }
  original.graph.relations.push({ id:'old' })
  const next = replaceText(original, '甲新乙')
  assert.deepEqual(next.graph.spans,[rows[0], { ...rows[2], start:2,end:3 }])
  assert.deepEqual(next.graph.relations,[])
  assert.equal(original.graph.relations.length,1)
  const repeated = replaceText({ ...original, text:'甲甲甲甲' },'甲甲甲')
  assert.deepEqual(repeated.graph.spans,[])
})
