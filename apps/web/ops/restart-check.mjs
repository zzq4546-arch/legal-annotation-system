import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { lab } from './lab.mjs'
import { prepare, service, session } from './service.mjs'
import { newRound, attemptPath } from '../phase-workflow.mjs'

// M6-08：相同隔离数据库上的正常停止—重启持久化检查；不操作任何现有服务。
await lab(async ctx => {
  await prepare(ctx.db, ctx.accounts)
  let beforeResults
  const taskPath = { value: '' }
  const tag = { value: '' }
  await service(ctx, ctx.port, async () => {
    const manager = await session(ctx.accounts, 'manager')
    const reviewer = await session(ctx.accounts, 'reviewer')
    const a = await session(ctx.accounts, 'annotator_a')
    const b = await session(ctx.accounts, 'annotator_b')
    beforeResults = await manager.get('/results')
    const users = { manager, reviewer, a, b }
    const { pair } = await newRound(users, ctx.accounts, 'M6-08 重启持久化 '+Date.now(), '本院认为，甲已履行义务，乙应支付价款。', 'v1.2')
    const task = pair[0]
    const path = attemptPath(task) + '/draft'
    taskPath.value = path
    const graph = { ...task.initial_draft.graph, spans: [{ id: randomUUID(), start: 0, end: task.document.text.length, kind: 'pending', label: null, unit_id: null }] }
    const saved = await a.draft(path, 'POST', { 'If-None-Match': '*' }, { graph, layout: { review_note: '重启前已确认保存' } })
    assert.equal(saved.status, 201, JSON.stringify(saved.body))
    assert.equal(saved.body.revision, 1)
    tag.value = saved.headers.etag
    await manager.api.dispose(); await reviewer.api.dispose(); await a.api.dispose(); await b.api.dispose()
  })
  // service() 正常停止子进程；第二个 service() 用同一隔离数据库重新启动，重新生成本次临时证书。
  rmSync(join(ctx.dir, 'tls-' + ctx.port + '.p12'), { force: true })
  rmSync(join(ctx.dir, 'tls-' + ctx.port + '.pem'), { force: true })
  await service(ctx, ctx.port, async () => {
    const a = await session(ctx.accounts, 'annotator_a')
    const manager = await session(ctx.accounts, 'manager')
    const restored = await a.draft(taskPath.value)
    assert.equal(restored.status, 200)
    assert.equal(restored.body.revision, 1)
    assert.equal(restored.body.layout.review_note, '重启前已确认保存')
    assert.equal(restored.body.graph.spans[0].start, 0)
    assert.equal(restored.body.graph.spans[0].kind, 'pending')
    assert.deepEqual(await manager.get('/results'), beforeResults)
    const updated = await a.draft(taskPath.value, 'PATCH', { 'If-Match': tag.value }, { graph: restored.body.graph, layout: { review_note: '重启后继续保存' } })
    assert.equal(updated.status, 200, JSON.stringify(updated.body))
    assert.equal(updated.body.revision, 2)
    const reread = await a.draft(taskPath.value)
    assert.equal(reread.body.revision, 2)
    assert.equal(reread.body.layout.review_note, '重启后继续保存')
    console.log('PASS M6-08 restart persistence', JSON.stringify({ revision: reread.body.revision, results: beforeResults.items?.length ?? beforeResults.length ?? null }))
    await manager.api.dispose(); await a.api.dispose()
  })
})
