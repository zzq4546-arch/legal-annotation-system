import assert from 'node:assert/strict'
import test from 'node:test'
import { createSegment, insertSegment, omissions, selectionError, touchesCluster } from './src/segments.ts'

const source = { text: '引言\n甲🙂𠮷\n“乙；丙”，丁。\n尾', reasoning_span: { start: 3, end: 17 } }
test('遗漏检查覆盖首尾和中间缺口，允许换行间隔', () => {
  assert.deepEqual(omissions(source, []), [source.reasoning_span])
  assert.deepEqual(omissions(source, [{ start: 4, end: 6 }, { start: 9, end: 16 }]),
    [{ start: 3, end: 4 }, { start: 6, end: 9 }, { start: 16, end: 17 }])
  assert.deepEqual(omissions(source, [{ start: 3, end: 8 }, { start: 9, end: 17 }]), [])
})

const check = (start, end, spans = []) => selectionError(source, { start, end }, spans)

test('正文取字按 UTF-16，保留换行、双引号和标点', () => {
  assert.equal(check(3, 17), '')
  assert.equal(source.text.slice(3, 17), '甲🙂𠮷\n“乙；丙”，丁。')
  assert.equal(source.text.slice(4, 8), '🙂𠮷')
  assert.equal(check(4, 8), '')
})

test('起点或终点都不能切断表情和扩展汉字', () => {
  for (const cut of [5, 7]) {
    assert.match(check(3, cut), /完整/)
    assert.match(check(cut, 17), /完整/)
  }
})

test('空区间、逆序、纯空白、非整数和跨范围输入均无效', () => {
  for (const [start, end] of [[3, 3], [4, 3], [8, 9], [3.5, 4], [3, NaN], [2, 4], [4, 18]]) {
    assert.notEqual(check(start, end), '')
  }
})

test('允许相邻，拒绝重复、交叉、覆盖和被包含', () => {
  const spans = [createSegment({ start: 4, end: 8 })]
  assert.equal(check(3, 4, spans), '')
  assert.equal(check(8, 17, spans), '')
  for (const [start, end] of [[4, 8], [3, 6], [6, 9], [3, 17], [4, 6]]) {
    assert.match(check(start, end, spans), /区间 1 重叠/)
  }
})

test('后插入的前段排在第一位，原区间身份和旧数组保持不变', () => {
  const second = createSegment({ start: 9, end: 17 })
  const first = createSegment({ start: 3, end: 8 })
  const old = [second]
  const result = insertSegment(old, first)
  assert.deepEqual(old, [second])
  assert.deepEqual(result, [first, second])
  assert.notEqual(result[0].id, second.id)
  assert.equal(result[1].id, second.id)
  assert.deepEqual(first, { id: first.id, start: 3, end: 8, kind: 'pending', label: null, unit_id: null })
})

test('组合字符只作提示，边界在结尾时不误报', () => {
  assert.equal(touchesCluster('e\u0301乙', { start: 0, end: 1 }), true)
  assert.equal(touchesCluster('e\u0301乙', { start: 0, end: 3 }), false)
})

test('遵守图契约的区间数上限', () => {
  const spans = Array(10000).fill(createSegment({ start: 3, end: 4 }))
  assert.match(check(4, 6, spans), /10000/)
})
