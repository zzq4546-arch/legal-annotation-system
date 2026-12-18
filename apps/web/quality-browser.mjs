import assert from 'node:assert/strict'

export async function checkQuality({users,pages,metrics,labels,finalReview}) {
  const {a,reviewer,manager} = users
  await a.get('/quality',403)
  const page = await manager.get('/quality?limit=1')
  assert.ok(page.next_cursor)
  const rounds = (await manager.get('/quality?limit=100')).items
  assert.ok(rounds.every(r=>!r.feedback && r.scores.every(s=>!s.review_id)))
  assert.ok(rounds.some(r=>r.trial && r.calibrated && !r.scores.length))
  const rows = (await reviewer.get('/quality?limit=100')).items
  const trial = rows.find(row=>row.title==='T13 单人校准')
  assert.match(trial.feedback,/跨类型反对/)
  assert.deepEqual(trial.scores,[])
  const item = id => rows.find(row=>row.work_item_id===id)
  const score = (id,phase) => item(id).scores.find(s=>s.phase===phase)
  assert.equal(item(metrics.low.id).scores.length,0)
  assert.ok(!item(metrics.high.id).scores.some(s=>s.review_id===metrics.high.body.review_id))
  const graph = score(labels.id,'RELATING')
  assert.deepEqual([graph.matched,graph.denominator],[0,3])
  const complete = score(finalReview.id,'RELATING')
  assert.deepEqual([complete.matched,complete.denominator],[10,10])
  const types = score(labels.id,'LABELING')
  assert.deepEqual([types.matched,types.basic,types.denominator],[1,3,4])
  const browser = pages.reviewer
  const click = name => browser.getByRole('button',{name,exact:true}).click()
  await click('质量看板')
  await browser.getByText(trial.feedback,{exact:true}).waitFor()
  await browser.getByLabel('筛选指南').selectOption(item(finalReview.id).guide_version_id)
  await browser.getByLabel('筛选任务').selectOption(item(finalReview.id).task_id)
  await click('关系')
  await browser.getByText('10/10 · 100.00%',{exact:true}).waitFor()
  await click('切分')
  await click('查看审查样本')
  await browser.getByText(/完整区间一致率 13\/13/).waitFor()
  console.log('通过：M4-11 质量看板三项筛选、历史定位、80% 临界、单侧空关系、试标校准及权限隔离')
}
