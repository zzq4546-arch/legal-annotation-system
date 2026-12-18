// 仅独立验收库。复用前面已生成的真实草稿和快照，不预填流程状态。
import assert from 'node:assert/strict'
import { client, isolatedDatabase } from './workflow-api.mjs'
import { attemptPath, claim, match, mine, openTask, postDecision, storeGraph, submit } from './phase-workflow.mjs'
import { click, see } from './draft-browser.mjs'
import { checkExport } from './export-browser.mjs'
import { signTeachingSamples } from './teaching-samples.mjs'
import { checkQuality } from './quality-browser.mjs'
import { checkTrial } from './trial-browser.mjs'

async function restoreOnNewDevice({ base, accounts, device, labels, users }) {
  const other = client(base, accounts.project, device)
  const task = labels.pair[0]
  const url = attemptPath(task) + '/draft'
  const old = await users.a.draft(url)
  await openTask(device,'要素练习','开始建关系')
  await see(device,'R3 · S(M(J(P1,P3),P2),P3)')
  assert.deepEqual((await other.draft(url)).body.graph,old.body.graph)
  const first = device.getByRole('button',{name:'图元 P1',exact:true})
  await first.focus()
  await first.press('ArrowDown')
  await click(device,'保存草稿')
  await see(device,'已保存 · 第 ' + (old.body.revision + 1) + ' 版')
  const latest = await other.draft(url)
  assert.deepEqual(latest.body.graph,old.body.graph)
  assert.ok(latest.body.layout.positions[old.body.graph.spans[0].id])
  const stale = await users.a.draft(url,'PATCH',match(old.headers.etag),
    { graph: old.body.graph, layout: old.body.layout })
  assert.equal(stale.status,412)
  const fake = structuredClone(old.body.graph)
  fake.spans[0].label = 'GF'
  const invalid = await other.draft(url,'PATCH',match(latest.headers.etag),{ graph:fake,layout:{} })
  assert.equal(invalid.status,422)
  assert.deepEqual((await other.draft(url)).body,latest.body)
  console.log('通过：第二个独立会话恢复嵌套关系，键盘改图后旧版返回 412，篡改本人要素拒绝')
  return other
}

async function checkHistory({ metrics, pages, device, users }) {
  const { high } = metrics
  const r = pages.reviewer
  await click(r,'刷新轮次')
  await r.locator('.choice').filter({hasText:'一致率 13'}).click()
  await r.getByLabel('历次审查').selectOption(high.body.review_id)
  await see(r,'历史审查 · 已失效，仅供复查')
  assert.equal(await r.getByRole('button',{name:'编辑统一底稿'}).count(),0)

  await click(device,'返回任务')
  await click(device,'刷新列表')
  await device.locator('.row').filter({hasText:'一致率 13'}).getByRole('button').click()
  await see(device,'退回原因 · 复核末段')
  const history = device.getByLabel('本人提交记录')
  await history.selectOption(high.body.inputs[0].submission_id)
  await see(device,'已提交 · 第 1 版 · 只读')
  assert.equal(await history.locator('option').count(),2)
  await users.a.get('/submissions/'+high.body.inputs[1].submission_id,404)
  if (process.env.M1_LAYOUT) await r.screenshot({path:'../../.local/review-history.png',fullPage:true})
}

async function readReview(reviewer,id) {
  const path = '/reviews/' + id
  const response = await reviewer.draft(path)
  assert.equal(response.status,200)
  return {path,...response}
}

async function redo({ users, metrics }) {
  const { a,b,reviewer } = users
  const { high } = metrics
  const work = () => reviewer.get('/work-items/' + high.id)
  const reopened = await claim(a,await mine(a,high.id))
  const old = reopened.initial_draft.graph
  assert.equal(old.spans.length,13)
  const tag = await storeGraph(a,reopened,old)
  assert.equal((await submit(a,reopened,tag)).status,201)
  const current = await readReview(reviewer,(await work()).current_review_id)
  assert.notEqual(current.body.input_sha256,high.body.input_sha256)
  assert.equal(current.body.inputs[1].submission_id,high.body.inputs[1].submission_id)
  const segments = old.spans.map(({start,end}) => ({start,end}))
  const align = () => postDecision(reviewer,current,'align',{ segments, reason:'退回后复核无遗漏' })
  const pair = await Promise.all([align(),align()])
  assert.deepEqual(pair.map(r => r.status).sort(),[200,412])
  const before = await readReview(reviewer,current.body.review_id)
  const [first,second] = await Promise.all([a,b].map(async u => claim(u,await mine(u, high.id))))
  assert.equal(first.my_progress.attempt,2)
  assert.equal(first.my_progress.segment_set_id,second.my_progress.segment_set_id)
  assert.notEqual(first.initial_draft.graph.spans[0].id,old.spans[0].id)
  const stale = await postDecision(reviewer,before,'return',{
    assignment_ids:[first.assignment_id],reason:'尝试已变化',impact_sha256:before.body.impact_sha256,
  })
  assert.equal(stale.status,409)
  assert.equal((await work()).stage,'LABELING')
  console.log('通过：本人及主裁历史只读、单席重交、双请求发布仅一次、新底稿及过期影响预览')
}

async function checkSnapshots({ finalReview, users, accounts, metrics }) {
  const { manager,reviewer,b } = users
  const { id,work,receipt } = finalReview
  const review = await readReview(reviewer,work.current_review_id)
  assert.equal(review.body.status,'OPEN')
  assert.equal(review.body.phase,'RELATING')
  const url = '/submissions/' + receipt.submission_id
  await b.get(url,404)
  // 具备主裁能力但未被指派到本轮的管理者，同样不能读双人输入或执行退回。
  await manager.write('/members',{login:'manager',previous:['MANAGE_WORK'],
    capabilities:['MANAGE_WORK','LEAD_REVIEW']},200,undefined,'PUT')
  await manager.get(review.path,404)
  await manager.get(url,404)
  const attempted = await postDecision(manager,review,'return',{
    reason:'非获派主裁',assignment_ids:[review.body.inputs[0].assignment_id],
  })
  assert.equal(attempted.status,404)

  const db = await isolatedDatabase()
  try {
    const snapshots = await db.query(`
      SELECT s.phase,s.diagram_confirmed,s.content_sha256=sha256(convert_to(
        jsonb_build_array(s.payload,s.layout)::text,'UTF8')) AS verified
      FROM submissions s WHERE s.work_item_id=$1`,[id])
    assert.equal(snapshots.rows.length,6)
    assert.ok(snapshots.rows.every(s => s.verified && s.diagram_confirmed === (s.phase==='RELATING')))
    const approvals = await db.query(`
      SELECT r.phase,r.status,count(*) AS inputs FROM reviews r JOIN review_inputs i ON r.id=i.review_id
      WHERE r.work_item_id=$1 GROUP BY r.id`,[id])
    assert.equal(approvals.rows.length,3)
    assert.ok(approvals.rows.every(r => r.inputs==='2'))
    const versions = await db.query('SELECT version_no,published_by FROM segment_sets WHERE work_item_id=$1 ORDER BY version_no',
      [metrics.high.id])
    assert.deepEqual(versions.rows.map(v => v.version_no),[1,2])
    assert.ok(versions.rows.every(v => v.published_by===accounts['reviewer.id']))
    const audit = await db.query("SELECT action FROM audit_events WHERE work_item_id=$1 AND action='PHASE_SUBMITTED'",[id])
    assert.equal(audit.rows.length,6)
    assert.equal((await db.query('SELECT id FROM final_results WHERE work_item_id=$1',[id])).rowCount,0)
  } finally {
    await db.end()
  }
  console.log('通过：未获派主裁无法读取或退回，六份快照摘要和审计吻合，终审仍待主裁签发')
}

function sign(user,review,key=crypto.randomUUID(),digest=review.body.input_sha256) {
  return user.draft(review.path+'/finalize','POST',
    {...match(review.headers.etag),'Idempotency-Key':key},{input_sha256:digest})
}

async function checkLedger(users,page,id) {
  const { reviewer,manager } = users
  const read = () => readReview(reviewer,id)
  const event = (review,fields) => postDecision(reviewer,review,'expert-events',fields)
  const confirm = review => postDecision(reviewer,review,'confirm-diagram',{})
  await click(page,'从席位 1 起稿')
  await page.getByLabel('图示复核说明').fill('已核对命题与关系。')
  await click(page,'保存裁定稿')
  await see(page,'裁定稿已保存')
  const saved = await read()
  assert.equal((await sign(reviewer,saved)).body.code,'SIGNATURE_BLOCKED')
  const question = {step:'OPEN',object_key:'GRAPH',question:'核对关系',basis:'表 9'}
  assert.equal((await postDecision(manager,saved,'expert-events',question)).status,404)
  assert.equal((await event(saved,{...question,object_key:'unknown'})).status,422)
  await click(page,'新增疑难项')
  await page.getByLabel('疑难问题').fill(question.question)
  await page.getByLabel('问题依据').fill(question.basis)
  await click(page,'保存台账')
  await see(page,'疑难台账 · 未决 1 项')
  const opened = await read()
  const case_id = opened.body.expert_events[0].case_id
  assert.equal((await event(saved,question)).status,412)
  assert.equal((await confirm(opened)).status,422)
  const resolve = {step:'RESOLVE',case_id,adopted:true,reason:'已核对应有关系'}
  assert.equal((await event(opened,resolve)).status,409)
  await click(page,'登记专家意见')
  await page.getByLabel('参会者').fill('专家甲')
  await page.getByLabel('会商日期').fill('2026-12-13')
  await page.getByLabel('专家意见',{exact:true}).fill('保留原关系')
  await click(page,'保存台账')
  await see(page,'意见　保留原关系')
  const opinion = await read()
  assert.equal((await confirm(opinion)).status,422)
  await click(page,'记录处理结论')
  await page.getByLabel('采纳动作').selectOption('yes')
  await page.getByLabel('处理理由').fill(resolve.reason)
  await click(page,'保存台账')
  await see(page,'疑难台账 · 未决 0 项')
  await click(page,'确认裁定图示')
  await see(page,'图示已确认，尚未签发。')
  const checked = await read()
  assert.equal(checked.body.diagram_checked_revision,checked.body.revision)
  assert.deepEqual(checked.body.candidate,saved.body.candidate)
  assert.deepEqual(checked.body.expert_events.map(e => e.step),['OPEN','OPINION','RESOLVE'])
  assert.equal((await event(checked,resolve)).status,409)
  const next = await event(checked,{...question,object_key:checked.body.comparison[0].object_key})
  assert.equal(next.status,200)
  assert.equal(next.body.diagram_checked_revision,null)
  assert.equal((await sign(reviewer,checked)).status,412)
  const pending = await read()
  assert.equal((await sign(reviewer,pending)).body.code,'SIGNATURE_BLOCKED')
  const additional = pending.body.expert_events.at(-1).case_id
  await event(pending,{step:'OPINION',case_id:additional,participants:'专家乙',meeting_date:'2026-12-13',opinion:'改标签'})
  await event(await read(),{...resolve,case_id:additional,adopted:false,reason:'保留原标签'})
  assert.equal((await confirm(await read())).status,200)
  await click(page,'刷新轮次')
  await see(page,'图示已确认，尚未签发。')
  await checkSignature(users,page,await read())
  console.log('通过：疑难项登记、主裁处理、未决阻断、确认与新增问题失效')
}

// 仅在隔离合成库暂时撤掉当前底稿或一份当前尝试，验证签发会重新读取依赖。
async function checkInputs(reviewer,review) {
  const db = await isolatedDatabase()
  const work = review.body.work_item_id
  try {
    const { rows } = await db.query('SELECT current_segment_set_id FROM work_items WHERE id=$1',[work])
    await db.query('UPDATE work_items SET current_segment_set_id=NULL WHERE id=$1',[work])
    try {
      assert.equal((await sign(reviewer,review)).body.code,'REVIEW_INPUT_CHANGED')
    } finally {
      await db.query('UPDATE work_items SET current_segment_set_id=$1 WHERE id=$2',[rows[0].current_segment_set_id,work])
    }
    const submission = review.body.inputs[0].submission_id
    const current = flag => db.query('UPDATE phase_progress SET is_current=$1 WHERE id=(SELECT progress_id FROM submissions WHERE id=$2)',[flag,submission])
    await current(false)
    try {
      assert.equal((await sign(reviewer,review)).body.code,'REVIEW_INPUT_CHANGED')
    } finally {
      await current(true)
    }
  } finally { await db.end() }
}

async function checkSignature({reviewer,manager,a},page,review) {
  assert.equal((await sign(manager,review)).status,404)
  assert.equal((await sign(a,review)).status,404)
  await checkInputs(reviewer,review)
  const wrong = '0'.repeat(64)
  assert.equal((await sign(reviewer,review,crypto.randomUUID(),wrong)).body.code,'REVIEW_INPUT_CHANGED')
  // 另一个页面同时签发，同时让第一个页面丢掉响应，检验原键核对。
  let key, first, other
  await page.route('**/finalize',async route => {
    key = route.request().headers()['idempotency-key']
    ;[first,other] = await Promise.all([route.fetch(),sign(reviewer,review)])
    await route.abort('failed')
  },{times:1})
  await click(page,'签发定稿')
  await click(page,'确认签发')
  await see(page,'签发结果待确认，请用原请求核对。')
  assert.deepEqual([first.status(),other.status].sort(),[200,201])
  assert.deepEqual(await first.json(),other.body)
  const response = page.waitForResponse(r => r.url().endsWith('/finalize'))
  await click(page,'核对签发结果')
  const replay = await response
  assert.equal(replay.status(),200)
  assert.equal(replay.request().headers()['idempotency-key'],key)
  assert.deepEqual(await replay.json(),other.body)
  const result = other.body
  const path = '/results/'+result.result_id
  assert.ok(other.headers.location.endsWith(path))
  await page.getByText('签发信息',{exact:true}).click()
  await see(page,'定稿编号 '+result.result_id)
  await see(page,'审查第 '+result.review_revision+' 版 · 只读')
  assert.deepEqual(await manager.get(path),result)
  await a.get(path,404)
  assert.equal((await sign(reviewer,review,key,wrong)).body.code,'IDEMPOTENCY_KEY_REUSED')
  assert.equal((await sign(reviewer,review,crypto.randomUUID(),wrong)).body.code,'ALREADY_FINALIZED')
  const signed = await readReview(reviewer,review.body.review_id)
  assert.equal(signed.body.status,'SIGNED')
  assert.equal((await postDecision(reviewer,signed,'confirm-diagram',{})).status,409)
  const db = await isolatedDatabase()
  try {
    const {rows} = await db.query(`
      SELECT graph,layout,source_map,content_sha256=sha256(convert_to(jsonb_build_array(graph,layout,source_map)::text,'UTF8')) AS valid,
        (SELECT count(*)::int FROM finalize_requests WHERE work_item_id=$1) AS receipts,
        (SELECT count(*)::int FROM audit_events WHERE work_item_id=$1 AND action='FINALIZED') AS audits
      FROM final_results WHERE work_item_id=$1`,[result.work_item_id])
    assert.deepEqual(rows,[{...review.body.candidate,source_map:review.body.source_map,valid:true,receipts:2,audits:1}])
  } finally { await db.end() }
  console.log('通过：T09 输入失效、主裁签发、并发唯一、断网核对、来源与只读定稿')
}

async function checkComparison({ users, pages, labels, finalReview }) {
  const { a,b,reviewer } = users
  const [first,second] = labels.pair
  const original = await a.draft(attemptPath(first) + '/draft')
  const tag = await storeGraph(b,second,second.initial_draft.graph,{ review_note:'请主裁核对关系。' })
  assert.equal((await submit(a,first,original.headers.etag,crypto.randomUUID(),true)).status,201)
  const done = await submit(b,second,tag,crypto.randomUUID(),true)
  assert.equal(done.body.stage_at_commit,'FINAL_REVIEW')
  const work = await reviewer.get('/work-items/' + labels.id)
  const review = await readReview(reviewer,work.current_review_id)
  const rows = review.body.comparison
  assert.equal(rows.filter(r => r.differences.includes('LABEL')).length,3)
  assert.equal(rows.filter(r => r.right === null).length,3)
  assert.equal(new Set(rows.map(r => r.object_key)).size,7)
  const page = pages.reviewer
  await click(page,'刷新轮次')
  await page.locator('.choice').filter({hasText:'表 9 练习'}).click()
  await see(page,'关系交并比 · 10/10 · 100.00%')
  await see(page,'未发现分歧，仍需确认图示。')
  await checkLedger(users,page,finalReview.work.current_review_id)
  await page.locator('.choice').filter({hasText:'要素练习'}).click()
  await see(page,'关系交并比 · 0/3 · 0.00%')
  const mode = page.getByLabel('终审对照')
  await mode.selectOption('diff')
  assert.equal(await page.locator('.comparison article').count(),6)
  await mode.selectOption('plain')
  assert.equal(await page.locator('.comparison [data-diff=true]').count(),0)
  await page.setViewportSize({width:390,height:844})
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.setViewportSize({width:1440,height:950})
  console.log('通过：终审双版比较、无分歧仍待确认、单侧空关系、标签差异、关闭提示及窄屏')
  assert.equal((await sign(reviewer,review)).body.code,'SIGNATURE_BLOCKED')
  await checkCandidate(users,page,review,original.body.graph)
}

async function checkCandidate({ reviewer,manager,a,b },page,review,original) {
  const { path,body,headers } = review
  const save = (user,tag,data) => user.draft(path+'/draft','PATCH',match(tag),data)
  await click(page,'从席位 2 起稿')
  page.once('dialog', d => d.dismiss())
  await click(page,'刷新轮次')
  await see(page,'修改仅保留在本页')
  const choose = i => page.getByLabel('选择分歧').selectOption(String(i))
  const decide = async (i,reason,button) => {
    await choose(i)
    await page.getByLabel('裁定理由').fill(reason)
    await click(page,button)
  }
  await decide(5,'采纳嵌套支持','采纳席位 1')
  await see(page,'R3 · S(M(J(P1,P3),P2),P3)')
  await decide(0,'保留判决结果','采纳席位 1')
  await page.getByText('重标要素',{exact:true}).click()
  await page.getByLabel('区间 3 标签',{exact:true}).selectOption('GM-O')
  await decide(1,'重新核对一般规范','记录手动重标')
  await page.setViewportSize({width:390,height:844})
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  if (process.env.M1_LAYOUT) await page.locator('.review-editor').screenshot({path:'../../.local/candidate.png'})
  await page.setViewportSize({width:1440,height:950})
  await click(page,'保存裁定稿')
  await see(page,'裁定稿已保存')
  const saved = await readReview(reviewer,body.review_id)
  assert.equal(saved.body.revision,2)
  const { graph,layout } = saved.body.candidate
  assert.equal(graph.spans[1].label,'JD')
  assert.equal(graph.spans[2].label,'GM-O')
  assert.equal(saved.body.issues.filter(i => i.resolved).length,3)
  const map = saved.body.source_map[body.inputs[0].submission_id]
  for (const edge of original.relations) {
    const item = graph.relations.find(x => x.id === map[edge.id])
    assert.notEqual(item.id,edge.id)
    assert.deepEqual(item.args,edge.args.map(id => map[id]))
  }
  const decisions = saved.body.issues.filter(i => i.resolved).map(i => i.decision)
  const data = { graph,layout,decisions,input_sha256:body.input_sha256 }
  const tag = saved.headers.etag
  for (const outsider of [manager,a]) assert.equal((await save(outsider,tag,data)).status,404)
  assert.equal((await save(reviewer,headers.etag,data)).status,412)
  const write = part => save(reviewer,tag,{...data,...part})
  assert.equal((await write({input_sha256:'0'.repeat(64)})).status,409)
  assert.equal((await write({graph:original})).status,422)
  assert.equal((await write({decisions:[...decisions,decisions[0]]})).status,422)
  assert.equal((await write({decisions:[{...decisions[0],reason:' '}]})).status,400)
  assert.equal((await write({graph:{...graph,spans:graph.spans.slice(1)}})).status,422)
  const invalidUnit = structuredClone(graph)
  invalidUnit.units.push({...graph.units[0],id:crypto.randomUUID()})
  assert.equal((await write({graph:invalidUnit})).status,422)
  const forged = structuredClone(decisions)
  forged.at(-1).source_submission_id = body.inputs[1].submission_id
  assert.equal((await write({decisions:forged})).status,422)
  assert.equal((await write({graph:{...graph,relations:[]}})).status,422)
  assert.deepEqual((await reviewer.get(path)).candidate,saved.body.candidate)
  const pair = await Promise.all([write({}),write({})])
  assert.deepEqual(pair.map(r => r.status).sort(),[200,412])
  await page.getByLabel('图示复核说明').last().fill('保留本页冲突内容')
  await click(page,'保存裁定稿')
  await see(page,'裁定稿已更新，请核对服务器版本')
  // 发生冲突时图示切换至只读，复核说明以文本显示。
  await page.locator('.review-editor').getByText('保留本页冲突内容',{exact:true}).waitFor()
  assert.ok(await page.getByRole('button',{name:'保存裁定稿',exact:true}).isDisabled())
  page.once('dialog', d => d.accept())
  await click(page,'采用服务器版本')
  await see(page,'主裁裁定稿 · 审查第 3 版')
  await click(page,'刷新轮次')
  await see(page,'主裁裁定稿 · 审查第 3 版')
  await choose(5)
  await see(page,'采纳席位 1 · 采纳嵌套支持')
  await click(page,'撤回决定并保留图')
  await click(page,'保存裁定稿')
  await see(page,'主裁裁定稿 · 审查第 4 版')
  const reopened = await readReview(reviewer,body.review_id)
  assert.equal(reopened.body.issues.at(-1).resolved,false)
  assert.equal(reopened.body.issues.at(-1).decision,null)
  assert.deepEqual(reopened.body.candidate.graph,graph)
  assert.deepEqual((await reviewer.get('/submissions/'+body.inputs[0].submission_id)).graph,original)
  const retired = await postDecision(reviewer,reopened,'return',{
    reason:'终审指定重做',assignment_ids:[body.inputs[1].assignment_id],
  })
  assert.equal(retired.status,200)
  const history = await readReview(reviewer,body.review_id)
  assert.equal(history.body.status,'SUPERSEDED')
  assert.deepEqual(history.body.candidate.graph,graph)
  assert.equal((await save(reviewer,history.headers.etag,data)).status,409)
  const db = await isolatedDatabase()
  try {
    const decisions = await db.query('SELECT id FROM review_decisions WHERE issue_id=ANY($1::uuid[])',
      [saved.body.issues.map(i=>i.issue_id)])
    assert.equal(decisions.rowCount,3)
    const audit = await db.query("SELECT id FROM audit_events WHERE work_item_id=$1 AND action='REVIEW_DRAFT_SAVED'",
      [body.work_item_id])
    assert.equal(audit.rowCount,3)
  } finally {
    await db.end()
  }
  await signRevisedCandidate(b,reviewer,saved)
  console.log('通过：T08 嵌套映射、独立重标、冲突回读、权限、伪造来源、丢失映射和签发后来源回查')
}

// 第二席重交后，新审查的分歧编号已变，主裁须逐项重新决定。只保留仍有效的第一席来源。
async function signRevisedCandidate(b,reviewer,saved) {
  const {work_item_id, candidate, inputs} = saved.body
  const task = await claim(b,await mine(b,work_item_id))
  const tag = await storeGraph(b,task,task.initial_draft.graph,{review_note:'复核后保留原判断'})
  assert.equal((await submit(b,task,tag,crypto.randomUUID(),true)).status,201)
  const work = await reviewer.get('/work-items/'+work_item_id)
  const fresh = await readReview(reviewer,work.current_review_id)
  const decisions = fresh.body.issues.map(({issue_id,object_key}) => {
    const old = saved.body.issues.find(i => i.object_key===object_key)
    return { ...(old.decision ?? {action:'EDIT',reason:'核对新版本后保留裁定稿'}),issue_id }
  })
  const data = { ...candidate,layout:{...candidate.layout,review_note:'复核全部关系'},
    decisions,input_sha256:fresh.body.input_sha256 }
  const stored = await reviewer.draft(fresh.path+'/draft','PATCH',match(fresh.headers.etag),data)
  assert.equal(stored.status,200)
  const checked = await postDecision(reviewer,{...stored,path:fresh.path},'confirm-diagram',{})
  assert.equal(checked.status,200)
  const done = await sign(reviewer,{...checked,path:fresh.path})
  assert.equal(done.status,201)
  const signed = await readReview(reviewer,fresh.body.review_id)
  assert.deepEqual(signed.body.source_map[inputs[0].submission_id],saved.body.source_map[inputs[0].submission_id])
  assert.equal(signed.body.source_map[inputs[1].submission_id],undefined)
  assert.deepEqual(signed.body.issues.map(i=>i.decision),decisions)
  assert.deepEqual(signed.body.candidate.graph,candidate.graph)
}

async function revoke({ users, finalReview, pages, device }, other) {
  const { manager,a,reviewer } = users
  const path = '/submissions/' + finalReview.receipt.submission_id
  await a.get(path)
  await other.get(path)
  await manager.write('/members',{login:'annotator_a',previous:['ANNOTATE'],capabilities:[]},200,undefined,'PUT')
  await a.get(path,401)
  await other.get(path,401)
  await reviewer.get('/reviews/' + finalReview.work.current_review_id,404)
  for (const page of [device,pages.a]) {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await page.getByLabel('密码').waitFor()
    assert.equal(await page.locator('mark, .diagram, .version-list').count(),0)
  }
  console.log('通过：撤销标注权限后两个会话均清屏、旧快照访问拒绝、主裁审查暂停')
}

export async function checkFullRound(context) {
  const other = await restoreOnNewDevice(context)
  await checkHistory(context)
  await redo(context)
  await checkSnapshots(context)
  await checkComparison(context)
  await checkTrial(context)
  await signTeachingSamples(context)
  await checkQuality(context)
  await checkExport(context)
  await revoke(context,other)
}
