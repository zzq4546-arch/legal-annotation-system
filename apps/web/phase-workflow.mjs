import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { client } from './workflow-api.mjs'
import { click, see, button } from './draft-browser.mjs'

export function phaseClients(base, accounts, pages) {
  return Object.fromEntries(Object.entries(pages).map(([key, page]) => [key, client(base, accounts.project, page)]))
}

export const attemptPath = task => '/assignments/' + task.assignment_id + '/progress/' + task.my_progress.progress_id
export const mine = async (user, work) => (await user.get('/assignments')).items.find(t => t.work_item_id === work)
export const claim = (user, task) => user.write('/assignments/' + task.assignment_id + '/claim', undefined, 200)
export const match = tag => ({ 'If-Match': tag })
export const submit = (user, task, tag, key = crypto.randomUUID(), confirmed = false) =>
  user.draft(attemptPath(task) + '/submit', 'POST', { ...match(tag), 'Idempotency-Key': key }, { diagram_confirmed: confirmed })

export async function newRound(users, accounts, title, text, version='v1.2',metadata={}) {
  const { manager, a, b } = users
  const preview = await manager.write('/documents/preview', { text }, 200)
  const doc = await manager.write('/documents', {
    ...metadata, text, title, original_sha256: preview.original_sha256, reasoning_start: '0', reasoning_end: String(text.length),
  }, 201, crypto.randomUUID())
  const guide = (await manager.get('/guides')).items.find(g => g.version === version)
  const work = await manager.write('/tasks', {
    title, document_version_id: doc.document_version_id, guide_version_id: guide.guide_version_id,
    lead_user_id: accounts['reviewer.id'], annotator_ids: [accounts['annotator_a.id'], accounts['annotator_b.id']],
  }, 201, crypto.randomUUID())
  const id = work.work_item_id
  await manager.write('/work-items/' + id + '/start', undefined, 200, crypto.randomUUID())
  const pair = await Promise.all([a, b].map(async u => claim(u, await mine(u, id))))
  return { id, pair }
}

const pending = (start, end) => ({ id: crypto.randomUUID(), start, end, kind: 'pending', label: null, unit_id: null })

async function saveNew(user, task, spans) {
  const graph = { ...task.initial_draft.graph, spans }
  const saved = await user.draft(attemptPath(task) + '/draft', 'POST', { 'If-None-Match': '*' }, { graph, layout: {} })
  assert.equal(saved.status, 201, JSON.stringify(saved.body))
  return saved.headers.etag
}

async function metricExample(users, accounts, n, passes) {
  const { a, b, manager, reviewer } = users
  const { id, pair } = await newRound(users, accounts, '一致率 ' + n, '甲'.repeat(n))
  const work = () => reviewer.get('/work-items/' + id)
  const single = count => Array.from({ length: count }, (_, i) => pending(i, i + 1))
  const tag = await saveNew(a, pair[0], single(n))
  assert.equal((await submit(a, pair[0], tag)).status, 201)
  assert.equal((await work()).current_review_id, null)
  const other = await saveNew(b, pair[1], [...single(n - 2), pending(n - 2, n)])
  assert.equal((await submit(b, pair[1], other)).status, 201)
  const path = '/reviews/' + (await work()).current_review_id
  const result = await reviewer.draft(path)
  assert.equal(result.status, 200)
  assert.deepEqual(result.body.segmentation_metric, {
    metric_version: 'metrics-v1', matched: n - 2, denominator: n, passes,
  })
  assert.match(result.headers.etag, /-OPEN-r1"/)
  for (const denied of [a, b, manager]) await denied.get(path, 404)
  return { id, pair, path, ...result }
}

export async function checkMetrics(base, accounts, pages) {
  const users = phaseClients(base, accounts, pages)
  const low = await metricExample(users, accounts, 10, false)
  const high = await metricExample(users, accounts, 13, true)
  const quality = await users.reviewer.get('/quality?limit=100')
  const metric = quality.items.find(r=>r.work_item_id===low.id).scores[0]
  assert.deepEqual([metric.matched,metric.denominator,metric.differences.BOUNDARY],[8,10,2])
  const r = pages.reviewer
  await click(r, '刷新轮次')
  await r.locator('.choice').filter({ hasText: '一致率 10' }).click()
  await see(r, '完整区间一致率 8/10 · 80.00%')
  await see(r, '未超过 80%，请退回修正')
  await r.getByLabel('仅看差异').check()
  assert.equal(await r.locator('.version-list div').count(), 3)
  await r.locator('.choice').filter({ hasText: '一致率 13' }).click()
  await see(r, '完整区间一致率 11/13 · 84.62%')
  await see(r, '可由主裁统一切分')
  console.log('通过：T02 未收齐、8/10 阻止统一、11/13 允许统一、主裁与差异视图')
  return { users, low, high }
}

export const postDecision = (user, source, name, data) => user.draft(source.path + '/' + name, 'POST',
  match(source.headers.etag), { input_sha256: source.body.input_sha256, ...data })

async function reviewedClick(page, label, suffix) {
  const reply = page.waitForResponse(r => r.url().endsWith('/' + suffix))
  page.once('dialog', dialog => dialog.accept())
  await click(page, label)
  const res = await reply
  assert.equal(res.status(), 200, await res.text())
  return res.json()
}

export async function checkReview({ users, low, high }, pages) {
  const { a, b, reviewer, manager } = users
  const reason = '复核末段'
  const data = { segments: [{ start: 0, end: 10 }], reason }
  assert.equal((await postDecision(reviewer, low, 'align', data)).status, 422)
  assert.equal((await postDecision(manager, high, 'align', data)).status, 404)
  assert.equal((await postDecision(reviewer, high, 'align', data)).status, 422)
  const retry = { assignment_ids: [low.pair[0].assignment_id], reason }
  assert.equal((await postDecision(reviewer, low, 'return', retry)).status, 200)
  assert.equal((await postDecision(reviewer, low, 'return', retry)).status, 412)
  const r = pages.reviewer
  await click(r, '编辑统一底稿')
  await r.getByLabel('处理理由').fill('择一，使用第一份完整切分')
  const work = await reviewedClick(r, '发布统一底稿', 'align')
  assert.equal(work.stage, 'LABELING')
  const pair = await Promise.all([a,b].map(async u => claim(u, await mine(u,high.id))))
  assert.deepEqual(pair[0].initial_draft, pair[1].initial_draft)
  assert.equal(pair[0].initial_draft.graph.spans.length, 13)
  assert.equal(pair[0].my_progress.segment_set_id, pair[1].my_progress.segment_set_id)
  assert.ok(pair[0].my_progress.segment_set_id)
  await click(r, '查看统一切分与重做影响')
  await click(r, '预览退回影响')
  await r.getByText(/独立标要素 · 席位 1/).waitFor()
  await r.getByLabel('退回席位 1').check()
  await r.getByLabel('处理理由').fill(reason)
  await reviewedClick(r, '确认退回', 'return')
  assert.equal((await postDecision(reviewer, high, 'align', data)).status, 412)
  const reopened = await claim(a, await mine(a,high.id))
  assert.equal(reopened.my_progress.attempt, 2)
  assert.equal(reopened.my_progress.return_reason, reason)
  const before = await a.get('/submissions/' + high.body.inputs[0].submission_id)
  assert.deepEqual(reopened.initial_draft.graph, before.graph)
  assert.equal((await a.draft(attemptPath(pair[0]) + '/draft')).status, 409)
  assert.equal((await reviewer.get(high.path)).status, 'SUPERSEDED')
  console.log('通过：T07 拒绝低分和错席、主裁发布、统一 ID、预览影响、退回、旧审查失效和快照回读')
}

export async function openTask(page, title, step) {
  await click(page, '刷新列表')
  const row = page.locator('.row').filter({ hasText: title })
  await row.getByRole('button').click()
  await click(page, step)
}

async function submitPage(page, label) {
  const response = page.waitForResponse(r => r.url().endsWith('/submit'))
  await click(page, label)
  await click(page, '确认提交')
  const result = await response
  assert.equal(result.status(), 201, await result.text())
  return result.json()
}

export async function publish(users, round, spans) {
  const { a,b,reviewer } = users
  const { id,pair } = round
  const receipts = await Promise.all([a,b].map(async (user,i) => {
    const rows = spans.map(s => pending(s.start,s.end))
    const tag = await saveNew(user,pair[i],rows)
    return submit(user,pair[i],tag)
  }))
  assert.deepEqual(receipts.map(r => r.status),[201,201])
  const work = await reviewer.get('/work-items/' + id)
  const path = '/reviews/' + work.current_review_id
  const review = await reviewer.draft(path)
  const publish = await postDecision(reviewer,{ path,...review },'align',{ segments:spans,reason:'一致' })
  assert.equal(publish.status,200, JSON.stringify(publish.body))
  return Promise.all([a,b].map(async u => claim(u, await mine(u,id))))
}

export async function checkLabels({ users }, pages, accounts) {
  const { a,b,reviewer } = users
  const round = await newRound(users, accounts, '要素练习', '甲乙丙丁')
  const spans = Array.from({length:4},(_,i) => ({start:i,end:i+1}))
  const [first,second] = await publish(users, round, spans)
  const page = pages.a
  await openTask(page,'要素练习','开始标要素')
  await see(page,'还有 4 个区间待标注或细分。')
  const assign = (index,code) => page.getByLabel('区间 ' + index + ' 标签', {exact:true}).selectOption(code)
  await assign(1,'SF')
  await assign(2,'JD')
  await assign(3,'GM')
  await assign(4,'SM-C')
  await see(page,'还有 1 个区间待标注或细分。')
  assert.ok(await button(page,'提交要素').isDisabled())
  await assign(3,'GM-L')
  await see(page,'N1 · 乙')
  await see(page,'P3 · 丁')
  await click(page,'保存草稿')
  await submitPage(page,'提交要素')
  const { graph } = second.initial_draft
  const url = attemptPath(second) + '/draft'
  const tag = await saveNew(b, second, graph.spans)
  assert.equal((await submit(b, second, tag)).status,422)
  const edit = data => b.draft(url,'PATCH',match(tag),{ graph:data,layout:{} })
  const bad = structuredClone(graph)
  bad.spans[0].id = crypto.randomUUID()
  assert.equal((await edit(bad)).status,422)
  const unit = {id:crypto.randomUUID(),name:'A1'}
  const labels = ['SF','IS','GM-I','SM']
  const mineGraph = { ...graph,units:[unit],spans:graph.spans.map((s,i) =>
    ({ ...s,kind:i===1?'non_proposition':'proposition',unit_id:i===1?null:unit.id,label:labels[i] })) }
  const saved = await edit(mineGraph)
  assert.equal(saved.status,200)
  assert.equal((await submit(b,second,saved.headers.etag)).status,201)
  const r = pages.reviewer
  await click(r,'刷新轮次')
  await r.locator('.choice').filter({hasText:'要素练习'}).click()
  await see(r,'具体标签相同 1/4 · 基础类型相同 3/4')
  await reviewedClick(r,'批准要素并进入关系阶段','approve-labels')
  const pair = await Promise.all([a,b].map(async u => claim(u,await mine(u,round.id))))
  assert.equal(pair[0].my_progress.phase,'RELATING')
  assert.equal(pair[0].initial_draft.graph.spans[1].label,'JD')
  assert.deepEqual(pair[1].initial_draft.graph,mineGraph)
  assert.equal(pair[0].my_progress.segment_set_id,first.my_progress.segment_set_id)
  console.log('通过：统一 ID 固定、P/N 独立编号、缺标拦截、标签差异复核和本人获准快照起稿')
  return { ...round, pair }
}

async function addLink(page,type,first,second) {
  await page.getByLabel('关系类型').selectOption(type)
  await page.getByLabel('参数 1',{exact:true}).selectOption({label:first})
  await page.getByLabel('参数 2',{exact:true}).selectOption({label:second})
  await click(page,'添加关系')
}

export async function checkRelations({a}, {pair}, pages) {
  const page = pages.a
  await openTask(page,'要素练习','开始建关系')
  const options = await page.getByLabel('参数 1',{exact:true}).innerText()
  assert.ok(!options.includes('JD'))
  await addLink(page,'J','P1 · SF','P3 · SM-C')
  await addLink(page,'M','R1 · J','P2 · GM-L')
  await addLink(page,'S','R2 · M','P3 · SM-C')
  await see(page,'R3 · S(M(J(P1,P3),P2),P3)')
  assert.ok(await button(page,'删除 R1').isDisabled())
  await click(page,'保存草稿')
  const path = attemptPath(pair[0]) + '/draft'
  await page.getByText(/^已保存 · 第/).waitFor()
  const {body,headers} = await a.draft(path)
  const {graph,layout} = body
  assert.equal(graph.relations.length,3)
  const reject = async (relations,re) => {
    const res = await a.draft(path,'PATCH',match(headers.etag),{graph:{...graph,relations},layout})
    assert.equal(res.status,422)
    assert.match(res.body.message,re)
  }
  const [joint,pairing,support] = graph.relations
  await reject([pairing,support],/R1.*不存在/)
  await reject([{...joint,args:[pairing.id,graph.spans[0].id]},pairing,support],/嵌套循环/)
  await reject([joint,pairing,{...support,args:[graph.spans[1].id,graph.spans[0].id]}],/R3.*非命题/)
  assert.deepEqual((await a.draft(path)).body.graph,graph)
  console.log('通过：T05 建立组合匹配和支持，删除引用、连接 JD、悬空及循环均被拒绝')
}

function fixture(name) {
  const url = new URL('../../docs/contracts/' + name + '.example.json', import.meta.url)
  return JSON.parse(readFileSync(url,'utf8'))
}

export async function storeGraph(user, task, graph, layout = {}) {
  const result = await user.draft(attemptPath(task) + '/draft','POST',{ 'If-None-Match':'*' },{ graph,layout })
  assert.equal(result.status,201,JSON.stringify(result.body))
  return result.headers.etag
}

// 只用样例提供的类型和参数。区间 ID 必须引用这次主裁发布的新底稿。
export async function sampleRound(users, accounts) {
  const sample = fixture('annotation-graph')
  const round = await newRound(users,accounts,'表 9 练习',fixture('document').text)
  const labels = await publish(users,round,sample.spans.map(({start,end}) => ({start,end})))
  const base = labels[0].initial_draft.graph
  const ids = new Map(base.spans.map((s,i) => [sample.spans[i].id,s.id]))
  const spans = sample.spans.map(s => ({...s,id:ids.get(s.id)}))
  const graph = { ...base,spans,units:sample.units }
  for (const [i,user] of [users.a,users.b].entries()) {
    const tag = await storeGraph(user,labels[i],graph)
    assert.equal((await submit(user,labels[i],tag)).status,201)
  }
  const work = await users.reviewer.get('/work-items/' + round.id)
  const path = '/reviews/' + work.current_review_id
  const info = await users.reviewer.draft(path)
  const approved = await postDecision(users.reviewer,{ path,...info },'approve-labels',{})
  assert.equal(approved.status,200)
  const pair = await Promise.all([users.a,users.b].map(async u => claim(u,await mine(u,round.id))))
  const relations = sample.relations.map(r => ({...r,args:r.args.map(x => ids.get(x) ?? x)}))
  return { ...round,pair,graph:{ ...graph,relations } }
}

export async function checkDiagram(users, accounts, pages) {
  const { a,b,reviewer } = users
  const { pair,graph,id } = await sampleRound(users,accounts)
  const layout = { review_note:'表 10 保留原表关系，P1 未在参数中引用，请复核。' }
  const tag = await storeGraph(a,pair[0],graph,layout)
  assert.equal((await submit(a,pair[0],tag)).status,422)
  const page = pages.a
  await click(page,'返回任务')
  await openTask(page,'表 9 练习','开始建关系')
  await see(page,'13 命题 · 10 关系 · 2 单元')
  await see(page,'R3 · S(M(J(P4,P5),P2),P6)')
  await see(page,'R7 · S(M(J(P8,P6),P3),P9)')
  const confirm = page.getByLabel(/已核对当前图示/)
  assert.ok(await button(page,'提交关系与图示').isDisabled())
  await confirm.check()
  assert.ok(await page.locator('.diagram-scroll').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  if (process.env.M1_LAYOUT) await page.locator('section.diagram').screenshot({path:'../../.local/diagram-mobile.png'})
  await page.setViewportSize({width:1440,height:950})
  const node = page.getByRole('button',{name:'图元 P1',exact:true})
  await node.scrollIntoViewIfNeeded()
  const bounds = await node.boundingBox()
  await page.mouse.move(bounds.x+22,bounds.y+18)
  await page.mouse.down()
  await page.mouse.move(bounds.x+42,bounds.y+38,{steps:5})
  await page.mouse.up()
  assert.ok(!await confirm.isChecked())
  await page.getByLabel('图中显示编号').selectOption('1')
  await click(page,'保存草稿')
  await see(page,'已保存 · 第 2 版')
  const saved = (await a.draft(attemptPath(pair[0]) + '/draft')).body
  assert.deepEqual(saved.graph,graph)
  assert.equal(saved.layout.order[0],graph.spans[1].id)
  assert.ok(saved.layout.positions[graph.spans[0].id])
  if (process.env.M1_LAYOUT) await page.locator('section.diagram').screenshot({path:'../../.local/diagram.png'})
  await confirm.check()
  const receipt = await submitPage(page,'提交关系与图示')
  assert.deepEqual((await a.get('/submissions/'+receipt.submission_id)).layout,saved.layout)
  const other = await storeGraph(b,pair[1],graph)
  assert.equal((await submit(b,pair[1],other,crypto.randomUUID(),true)).status,422)
  const noted = await b.draft(attemptPath(pair[1])+'/draft','PATCH',match(other),{ graph,layout })
  const result = await submit(b,pair[1],noted.headers.etag,crypto.randomUUID(),true)
  assert.equal(result.body.stage_at_commit,'FINAL_REVIEW')
  const work = await reviewer.get('/work-items/'+id)
  assert.equal((await reviewer.get('/reviews/'+work.current_review_id)).inputs.length,2)
  console.log('通过：T04 表 9 和表 10、拖动、换号、确认失效、图快照与待终审')
  return { id, pair, work, graph, receipt }
}

export async function checkSubmissions(base, accounts, pages) {
  const { a, b, reviewer, manager } = phaseClients(base, accounts, pages)
  const task = (await a.get('/assignments')).items.find(t => t.task_title === '切分练习')
  const other = await claim(b, await mine(b, task.work_item_id))
  const path = attemptPath(task) + '/draft'
  const { body, headers } = await a.draft(path)
  const { graph, layout } = body
  const key = crypto.randomUUID()
  const tag = headers.etag
  assert.equal((await submit(a, task, tag.replace('-r2', '-r1'))).status, 412)
  const gaps = { ...other.initial_draft.graph, spans: graph.spans.slice(1) }
  const saved = await b.draft(attemptPath(other) + '/draft', 'POST', { 'If-None-Match': '*' }, { graph: gaps, layout })
  assert.equal((await submit(b, other, saved.headers.etag)).status, 422)

  // 实际编辑后未存不能提交。撤销回已存版，模拟正式提交成功但回执丢失。
  const page = pages.a
  assert.equal(await button(page, '回到图示').count(), 0)
  assert.equal(await button(page, '编辑关系').count(), 0)
  await click(page, '删除区间 1')
  assert.ok(await button(page, '提交切分').isDisabled())
  await see(page, '还有 1 处未划框文字')
  await click(page, '撤销删除')
  let first
  await page.route('**/submit', async route => {
    const response = await route.fetch()
    first = await response.json()
    assert.equal(response.status(), 201)
    await route.abort()
  }, { times: 1 })
  await click(page, '提交切分')
  await click(page, '确认提交')
  await page.getByText(/请用原请求核对结果/).waitFor()
  await click(page, '核对提交结果')
  await click(page, '查看已提交')
  await see(page, '已提交 · 第 2 版 · 只读')
  assert.equal(first.waiting_for_others_at_commit, true)
  const read = '/submissions/' + first.submission_id
  assert.deepEqual((await a.get(read)).graph, graph)
  for (const denied of [manager, reviewer, b]) await denied.get(read, 404)
  assert.equal((await a.draft(path, 'PATCH', match(tag), { graph, layout })).status, 409)
  const complete = await b.draft(attemptPath(other) + '/draft', 'PATCH', match(saved.headers.etag), { graph, layout })
  const send = () => submit(b, other, complete.headers.etag, key)
  const pair = await Promise.all([send(), send()])
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 201])
  assert.deepEqual(pair[0].body, pair[1].body)
  assert.equal(pair[0].body.stage_at_commit, 'SEGMENT_REVIEW')
  assert.equal((await submit(b, other, complete.headers.etag, key, true)).status, 409)
  assert.deepEqual((await reviewer.get(read)).graph, graph)
  assert.deepEqual((await a.get(read)).graph, graph)
  console.log('通过：遗漏、旧版、提交丢回执、安全重放、并发提交、只读快照和主裁权限')
}
