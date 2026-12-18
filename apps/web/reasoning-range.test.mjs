import test from 'node:test'
import assert from 'node:assert/strict'
import { excerpt, reasoningHints } from './src/reasoningRange.ts'

test('判决书候选以全文 UTF-16 计数，保留内部空格和换行', () => {
  const text = '案首🙂\n本院认为，\n  事实清楚。\n判决如下：甲'
  const [hint] = reasoningHints(text)
  assert.equal(hint.start, 5)
  assert.equal(hint.bounded, true)
  assert.equal(excerpt(text, hint), '本院认为，\n  事实清楚。')
})

test('裁判理由按章节结束，多次出现保留候选，缺少结束语时提示', () => {
  const text = '裁判理由\n甲\n相关法条\n乙\n裁判理由\n丙'
  const hints = reasoningHints(text)
  assert.deepEqual(hints.map(h => excerpt(text,h)), ['裁判理由\n甲','裁判理由\n丙'])
  assert.deepEqual(hints.map(h => h.bounded), [true,false])
  assert.deepEqual(reasoningHints('无匹配'), [])
  assert.equal(reasoningHints('本院认为'.repeat(500)).length,20)
})

test('指导案例的下一标题及方括号不会混入说理候选', () => {
  const text = '【基本案情】\n案首\n【裁判理由】\n原文🙂\n【关联索引】\n其他'
  const [hint] = reasoningHints(text)
  assert.equal(excerpt(text,hint),'【裁判理由】\n原文🙂')
})

test('错误边界不隐式取整或截断', () => {
  for (const [start,end] of [[-1,2],[1,1],[1,0],[0,3],[0.5,2],[0,NaN]]) {
    assert.equal(excerpt('甲乙',{start,end}),'')
  }
})
