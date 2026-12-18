import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createSegment, revise, revisionError, segmentLimit } from './src/segments.ts'
import { commaHints, splitAdvice, suggest } from './src/suggestions.ts'

const sample = JSON.parse(readFileSync(new URL('../api/src/test/resources/segmentation-t03.json', import.meta.url)))
const original = sample.spans.map(createSegment)
const source = text => ({ text, reasoning_span: { start: 0, end: text.length } })
const piece = (start, end) => createSegment({ start, end })
const resize = (start, end) => ({ kind: 'resize', span: { start, end } })
const split = at => ({ kind: 'split', at })
const merge = { kind: 'merge' }

function cuts(text, onlyPeriod = false) {
  const result = suggest(source(text), [], onlyPeriod, segmentLimit)
  return result.items.map(item => text.slice(item.start, item.end))
}

test('T03 初切与 Java 共用绝对坐标，保留引语、标点和跨行过渡语', () => {
  const { items, skipped, unbalanced } = suggest(sample, [], false, segmentLimit)
  assert.equal(skipped, 0)
  assert.equal(unbalanced, false)
  assert.deepEqual(items.map(({ start, end }) => ({ start, end, text: sample.text.slice(start, end) })), sample.spans)
  assert.deepEqual(items.map(item => commaHints(sample, item)), [[], [39], []])
})

test('嵌套双引号、半角引号和全角引号内的标点不会拆开引文', () => {
  assert.deepEqual(cuts('甲“乙“丙；丁”。戊”己；"庚。辛;壬"。＂癸；子＂。'),
    ['甲“乙“丙；丁”。戊”己；', '"庚。辛;壬"。', '＂癸；子＂。'])
  const doc = source('甲“乙，丙；丁”戊，己。')
  assert.deepEqual(commaHints(doc, { start: 2, end: doc.text.length }), [10])
})

test('仅句号模式保留分号，句末无标点、连续标点和纯空白均可处理', () => {
  assert.deepEqual(cuts(' 甲；乙。\n丙;丁', true), ['甲；乙。', '丙;丁'])
  assert.deepEqual(cuts('甲；；\n乙;丙。\n 末  '), ['甲；；', '乙;', '丙。', '末'])
  assert.deepEqual(cuts(' \n　'), [])
})

test('未闭合引语不擅自拆分，孤立右引号也提示人工复核', () => {
  for (const text of ['甲“乙。丙；', '甲”乙。']) {
    assert.equal(suggest(source(text), [], false, 100).unbalanced, true)
    assert.deepEqual(cuts(text), [text])
  }
})

test('逗号仅供复核，过渡语和引号内的逗号不列为快捷拆分点', () => {
  const doc = source('因此，甲，综上来看，乙，丙。')
  assert.deepEqual(commaHints(doc, doc.reasoning_span), [5, 12])
  assert.deepEqual(cuts(doc.text), [doc.text])
})

test('手动指定引语内部或过渡语后的拆分点时提示人工核对', () => {
  assert.match(splitAdvice(sample, original[0], 13), /引语/)
  assert.match(splitAdvice(sample, original[1], 30), /过渡语/)
  assert.match(splitAdvice(sample, original[1], 34), /过渡语/)
  assert.match(splitAdvice(sample, original[2], 50), /过渡语/)
  assert.equal(splitAdvice(sample, original[1], 39), '')
})

test('预览跳过与手工区间相交的整句，达到上限明确报告', () => {
  const once = suggest(sample, [piece(12, 20), piece(25, 44)], false, 2)
  assert.equal(once.skipped, 2)
  assert.deepEqual(once.items.map(s => s.start), [45])
  const full = suggest(sample, original, false, 10)
  assert.equal(full.items.length, 0)
  assert.equal(full.skipped, 3)
  assert.equal(suggest(sample, [], false, 2).overflow, true)
})

test('修改边界保留原 ID 和其他段，拒绝越界、交叉、越过邻段和切断扩展字', () => {
  const next = revise(sample, original, 1, resize(25, 39))
  assert.equal(next[1].id, original[1].id)
  assert.equal(next[1].end, 39)
  assert.equal(original[1].end, 44)
  assert.equal(next[2], original[2])
  for (const [index, change] of [[0, resize(0, 18)], [0, resize(5, 11)], [1, resize(23, 44)],
    [1, resize(25, 47)], [0, resize(45, 53)], [1, resize(24, 25)]]) {
    assert.ok(revisionError(sample, original, index, change))
    assert.equal(revise(sample, original, index, change), original)
  }
})

test('拆分后仅右段新建 ID，合并可恢复原坐标和 ID，输入不变', () => {
  const next = revise(sample, original, 1, split(39))
  assert.deepEqual(next.map(s => [s.start, s.end]), [[5, 24], [25, 39], [39, 44], [45, 55]])
  assert.equal(next[1].id, original[1].id)
  assert.equal(new Set(next.map(s => s.id)).size, 4)
  assert.deepEqual(revise(sample, next, 1, merge), original)
  assert.equal(original.length, 3)
})

test('拒绝非法拆分点、半个代理对、空白子段和超过 10000 个区间的操作', () => {
  for (const at of [NaN, 4, 5, 6.5, 11, 24, 25]) {
    assert.equal(revise(sample, original, 0, split(at)), original)
  }
  const doc = source('甲🙂\n')
  assert.match(revisionError(doc, [piece(0, 4)], 0, split(2)), /切断/)
  assert.match(revisionError(doc, [piece(0, 4)], 0, split(3)), /空白/)
  assert.match(revisionError(sample, Array(segmentLimit).fill(original[0]), 0, split(8)), /10000/)
})

test('合并跨行保留换行，不能越过实质缺口或越过末尾', () => {
  const next = revise(sample, original, 0, merge)
  assert.equal(sample.text.slice(next[0].start, next[0].end), sample.spans.slice(0, 2).map(s => s.text).join('\n'))
  assert.equal(next[1], original[2])
  assert.match(revisionError(sample, [original[0], original[2]], 0, merge), /未划框/)
  assert.equal(revise(sample, original, 2, merge), original)
})
