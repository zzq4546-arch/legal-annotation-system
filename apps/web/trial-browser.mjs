import assert from 'node:assert/strict'
import { click, see } from './draft-browser.mjs'
import { isolatedDatabase } from './workflow-api.mjs'
import { attemptPath, claim, match, mine, postDecision, storeGraph, submit } from './phase-workflow.mjs'

const title = 'T13 单人校准'
const reason = '核对同一关系的代表命题'
const feedback = '已核对跨类型反对，请保留原文依据。'

async function dispatch({users:{manager},pages,accounts}) {
  const text = '甲乙丙丁'
  const preview = await manager.write('/documents/preview',{text},200)
  const doc = await manager.write('/documents',{text,title,original_sha256:preview.original_sha256,
    reasoning_start:'0',reasoning_end:'4'},201,crypto.randomUUID())
  const page = pages.manager
  await click(page,'任务轮次')
  await click(page,'文书导入')
  await click(page.locator('.row').filter({hasText:title}),'查看与分派')
  await page.getByLabel('分派模式').selectOption('trial')
  await page.getByLabel('试标原因').fill(reason)
  await page.getByLabel('试标员',{exact:true}).selectOption({label:'annotator_a'})
  await page.getByLabel('主裁',{exact:true}).selectOption({label:'reviewer'})
  await page.getByLabel('指南版本').selectOption({label:'v1.2'})
  const response = page.waitForResponse(r=>r.url().endsWith('/trials'))
  await click(page,'创建分派')
  const created = await response
  assert.equal(created.status(),201,await created.text())
  const work = await created.json()
  assert.equal(work.document_version_id,doc.document_version_id)
  assert.equal(work.trial_reason,reason)
  const data = created.request().postDataJSON()
  const key = created.request().headers()['idempotency-key']
  assert.equal((await manager.write('/trials',data,200,key)).work_item_id,work.work_item_id)
  await manager.write('/trials',{...data,reason:' '},400,crypto.randomUUID())
  await manager.write('/trials',{...data,annotator_id:accounts['reviewer.id']},422,crypto.randomUUID())
  const {annotator_id,reason:_,...rest} = data
  await manager.write('/tasks',{...rest,annotator_ids:[annotator_id]},422,crypto.randomUUID())
  await see(page,'指南已确认 1 / 1')
  const started = page.waitForResponse(r=>r.url().endsWith('/'+work.work_item_id+'/start'))
  await click(page,'启动切分')
  assert.equal((await started).status(),200)
  return work.work_item_id
}

async function submitPhase(users,id,prepare) {
  const {a,b,reviewer} = users
  const task = await claim(a,await mine(a,id))
  assert.equal(task.trial_reason,reason)
  assert.equal(await mine(b,id),undefined)
  const graph = await prepare(task,task.initial_draft.graph)
  const tag = await storeGraph(a,task,graph,{review_note:'试标核查'})
  const done = await submit(a,task,tag,crypto.randomUUID(),task.my_progress.phase==='RELATING')
  assert.equal(done.status,201,JSON.stringify(done.body))
  const work = await reviewer.get('/work-items/'+id)
  const path = '/reviews/'+work.current_review_id
  const review = {path,...await reviewer.draft(path)}
  assert.equal(review.body.inputs.length,1)
  assert.equal(review.body.trial_reason,reason)
  assert.equal(review.body.segmentation_metric,null)
  await b.get(path,404)
  return review
}

function segments(task,graph) {
  const spans = [0,1,2,3].map(start=>({id:crypto.randomUUID(),start,end:start+1,kind:'pending',label:null,unit_id:null}))
  return {...graph,spans}
}

function labels(task,graph) {
  const unit = {id:crypto.randomUUID(),name:'A1'}
  const spans = graph.spans.map((s,i)=>({...s,kind:'proposition',label:['SF','GF','SM-C','SF'][i],unit_id:unit.id}))
  return {...graph,spans,units:[unit]}
}

async function relations(a,task,graph) {
  const [p,q,r,s] = graph.spans.map(x=>x.id)
  const edge = (type,...args)=>({type,id:crypto.randomUUID(),unit_id:graph.units[0].id,args})
  const same = edge('I',q,p)
  async function reject(rows,pattern) {
    const reply = await a.draft(attemptPath(task)+'/draft','POST',{'If-None-Match':'*'},
      {graph:{...graph,relations:rows},layout:{}})
    assert.equal(reply.status,422)
    assert.match(reply.body.message,pattern)
  }
  await reject([same,edge('A',p,r)],/序号最大/)
  const joint = edge('J',p,s)
  const matching = edge('M',joint.id,q)
  joint.args[0] = matching.id
  await reject([edge('S',joint.id,q),joint,matching],/嵌套循环 R2 → R3 → R2/)
  return {...graph,relations:[same,edge('A',q,r),edge('S',r,s)]}
}

export async function checkTrial(context) {
  const {users,pages} = context
  const {a,reviewer} = users
  const id = await dispatch(context)
  const split = await submitPhase(users,id,segments)
  const ranges = [0,1,2,3].map(start=>({start,end:start+1}))
  assert.equal((await postDecision(reviewer,split,'align',{reason,segments:ranges})).status,200)
  const labeled = await submitPhase(users,id,labels)
  assert.equal((await postDecision(reviewer,labeled,'approve-labels',{})).status,200)
  const final = await submitPhase(users,id,(task,graph)=>relations(a,task,graph))
  assert.equal((await postDecision(reviewer,final,'confirm-diagram',{})).status,409)
  const signed = await reviewer.draft(final.path+'/finalize','POST',
    {...match(final.headers.etag),'Idempotency-Key':crypto.randomUUID()},{input_sha256:final.body.input_sha256})
  assert.equal(signed.status,404)
  assert.equal((await postDecision(reviewer,final,'complete-trial',{feedback:' '})).status,400)
  const page = pages.reviewer
  await click(page,'刷新轮次')
  await page.locator('.choice').filter({hasText:title}).click()
  await see(page,'单人试标复核')
  await see(page,'试标原因　'+reason)
  await see(page,'R1 · 跨类型同一（GF / SF），请人工复核。')
  await see(page,'R2 · 跨类型反对（GF / SM），请人工复核。')
  assert.equal(await page.locator('.comparison,.review-editor').count(),0)
  await click(page,'填写校准意见')
  await page.getByLabel('校准意见',{exact:true}).fill(feedback)
  page.once('dialog',dialog=>dialog.accept())
  await click(page,'确认完成试标')
  await see(page,'校准意见　'+feedback)
  assert.equal((await mine(a,id)).trial_feedback,feedback)
  assert.equal((await postDecision(reviewer,final,'complete-trial',{feedback})).status,412)
  const db = await isolatedDatabase()
  try {
    const {rows} = await db.query(`
      SELECT stage,(SELECT count(*)::int FROM segmentation_metrics WHERE work_item_id=$1) AS metrics,
        (SELECT count(*)::int FROM final_results WHERE work_item_id=$1) AS results,
        (SELECT count(*)::int FROM submissions WHERE work_item_id=$1) AS inputs
      FROM work_items WHERE id=$1`,[id])
    assert.deepEqual(rows,[{stage:'TRIAL_COMPLETED',metrics:0,results:0,inputs:3}])
  } finally { await db.end() }
  console.log('通过：T13 单人试标三阶段、单列复核、校准反馈、跨类型提示、同一代表、成环路径及正式数据隔离')
}
