import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { lab } from './lab.mjs'
import { prepare, service, session } from './service.mjs'
import { newRound, attemptPath } from '../phase-workflow.mjs'

const OUT = process.env.M608_METRIC_OUT || ''
const single = n => Array.from({ length: n }, (_, i) => [i, i + 1])
const spans = ranges => ranges.map(([start, end]) => ({ id: randomUUID(), start, end, kind: 'pending', label: null, unit_id: null }))
const cases = [
  ['01 完全一致', 6, single(6), single(6), 6, 6, true],
  ['02 完全不一致', 6, single(6), [[0,2],[2,4],[4,6]], 0, 6, false],
  ['03 只有一个区间不同', 6, single(6), [...single(4), [4,6]], 4, 6, false],
  ['04 单区间拆分', 10, [[0,2],[2,4],[4,6],[6,8],[8,10]], [[0,1],[1,2],[2,4],[4,6],[6,8],[8,10]], 4, 6, false],
  ['05 多区间合并', 8, single(8), [...single(4), [4,8]], 4, 8, false],
  ['06 起点相同终点不同', 6, [[0,2],[2,4],[4,6]], [[0,3],[3,6]], 0, 3, false],
  ['07 终点相同起点不同', 6, [[0,2],[2,4],[4,6]], [[0,1],[1,3],[3,6]], 0, 3, false],
  ['08 文本相同位置不同', 4, single(4), [[0,2],[2,4]], 0, 4, false],
  ['09 区间顺序不同（规范化后同集合）', 6, single(6), [...single(6)].reverse(), 6, 6, true],
  ['10 低于80%', 10, single(10), [...single(7), [7,10]], 7, 10, false],
  ['11 恰好80%', 10, single(10), [...single(8), [8,10]], 8, 10, false],
  ['12 略高于80%', 11, single(11), [...single(9), [9,11]], 9, 11, true],
  ['13 100%', 12, single(12), single(12), 12, 12, true],
  ['14 极端有效边界（801/1000=80.1%）', 1000, single(1000), [...single(801), [801,1000]], 801, 1000, true],
]

await lab(async ctx => {
  await prepare(ctx.db, ctx.accounts)
  const results = []
  await service(ctx, ctx.port, async () => {
    const manager = await session(ctx.accounts, 'manager')
    const reviewer = await session(ctx.accounts, 'reviewer')
    const a = await session(ctx.accounts, 'annotator_a')
    const b = await session(ctx.accounts, 'annotator_b')
    const users = { manager, reviewer, a, b }
    for (const [name, len, ra, rb, expM, expD, expPass] of cases) {
      const text = '甲'.repeat(len)
      const { id, pair } = await newRound(users, ctx.accounts, '指标边界 '+name, text, 'v1.2')
      // 09 的顺序不同：服务端 DraftEdit 要求按起点升序；先验证逆序被拒，再把两份结果按规则规范化顺序提交，
      // 与现有 insertSegment 自动排序一致。其余用例直接按升序提交。
      let bRanges = rb
      if (name.startsWith('09')) {
        const bad = await b.draft(attemptPath(pair[1]) + '/draft', 'POST', { 'If-None-Match': '*' }, { graph: { ...pair[1].initial_draft.graph, spans: spans(rb) }, layout: {} })
        assert.equal(bad.status, 422, '逆序区间应被拒绝')
        bRanges = [...rb].reverse()
      }
      const sa = await a.draft(attemptPath(pair[0]) + '/draft', 'POST', { 'If-None-Match': '*' }, { graph: { ...pair[0].initial_draft.graph, spans: spans(ra) }, layout: {} })
      assert.equal(sa.status, 201, name + ' A 草稿 ' + JSON.stringify(sa.body))
      const sb = await b.draft(attemptPath(pair[1]) + '/draft', 'POST', { 'If-None-Match': '*' }, { graph: { ...pair[1].initial_draft.graph, spans: spans(bRanges) }, layout: {} })
      assert.equal(sb.status, 201, name + ' B 草稿 ' + JSON.stringify(sb.body))
      const subA = await a.draft(attemptPath(pair[0]) + '/submit', 'POST', { 'If-Match': sa.headers.etag, 'Idempotency-Key': randomUUID() }, { diagram_confirmed: false })
      assert.equal(subA.status, 201, name + ' A 提交 ' + JSON.stringify(subA.body))
      const mid = await reviewer.get('/work-items/' + id)
      assert.equal(mid.current_review_id, null, name + ' 单人提交不应提前计算')
      const subB = await b.draft(attemptPath(pair[1]) + '/submit', 'POST', { 'If-Match': sb.headers.etag, 'Idempotency-Key': randomUUID() }, { diagram_confirmed: false })
      assert.equal(subB.status, 201, name + ' B 提交 ' + JSON.stringify(subB.body))
      const work = await reviewer.get('/work-items/' + id)
      assert(work.current_review_id, name + ' 收齐后应产生审查')
      const review = await reviewer.draft('/reviews/' + work.current_review_id)
      assert.equal(review.status, 200)
      const metric = review.body.segmentation_metric
      const actual = { matched: metric.matched, denominator: metric.denominator, passes: metric.passes }
      assert.deepEqual(actual, { matched: expM, denominator: expD, passes: expPass }, name + ' ' + JSON.stringify(actual))
      results.push({ name, length: len, expected: { matched: expM, denominator: expD, passes: expPass }, actual, metricVersion: metric.metric_version })
      console.log('PASS', name, JSON.stringify(actual))
    }
    await manager.api.dispose(); await reviewer.api.dispose(); await a.api.dispose(); await b.api.dispose()
  })
  if (OUT) writeFileSync(OUT, JSON.stringify({ total: results.length, results }, null, 2))
})
