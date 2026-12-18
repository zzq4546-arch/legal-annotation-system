import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { startCandidate } from './src/adjudication.ts'
import { claim, match, mine, newRound, postDecision, publish, storeGraph, submit } from './phase-workflow.mjs'

async function currentReview(reviewer, id) {
  const work = await reviewer.get('/work-items/' + id)
  const path = '/reviews/' + work.current_review_id
  return { path, ...await reviewer.draft(path) }
}

export async function submitPair(users, tasks, graph, confirmed) {
  await Promise.all(users.map(async (user,i) => {
    const tag = await storeGraph(user,tasks[i],graph)
    const result = await submit(user,tasks[i],tag,crypto.randomUUID(),confirmed)
    assert.equal(result.status,201,JSON.stringify(result.body))
  }))
}

export async function sign(reviewer, id, graph) {
  const review = await currentReview(reviewer,id)
  const { path } = review
  const data = { ...startCandidate(graph), decisions:[], input_sha256:review.body.input_sha256 }
  const stored = await reviewer.draft(path+'/draft','PATCH',match(review.headers.etag),data)
  assert.equal(stored.status,200,JSON.stringify(stored.body))
  const checked = await postDecision(reviewer,{...stored,path},'confirm-diagram',{})
  assert.equal(checked.status,200,JSON.stringify(checked.body))
  const signed = await reviewer.draft(path+'/finalize','POST',
    { ...match(checked.headers.etag),'Idempotency-Key':crypto.randomUUID() },
    { input_sha256:checked.body.input_sha256 })
  assert.equal(signed.status,201,JSON.stringify(signed.body))
}

// 最后一份样例绑定另一版实传指南，供跨版本归档和教学隔离回归共用。
async function publishGuide({ a,b,manager },page) {
  const version = '合成 DOCX 指南'
  const file = {name:'guide.docx',mimeType:'application/octet-stream',
    buffer:readFileSync('../api/target/test-documents/paragraphs.docx')}
  const button = name => page.getByRole('button',{name,exact:true})
  await button('标注指南').click()
  await button('发布新版本').click()
  await page.getByLabel('版本号',{exact:true}).fill(version)
  await page.getByLabel('从原件发布指南').check()
  await page.locator('input[type=file]').setInputFiles(file)
  const response = page.waitForResponse(r=>r.url().endsWith('/guides/from-file'))
  await button('确认发布').click()
  const reply = await response
  assert.equal(reply.status(),201)
  const guide = await reply.json()
  assert.equal(guide.version,version)
  const url = '/guides/from-file'
  await a.write(url,{version,file},403)
  const replay = await manager.write(url,{version,file},200)
  assert.equal(replay.guide_version_id,guide.guide_version_id)
  await manager.write('/guides',{version,content:guide.rules.content},409)
  for (const actor of [a,b]) await actor.write('/guides/'+guide.guide_version_id+'/ack',undefined,204,undefined,'PUT')
  return version
}

// 十份独立正文都通过双人三阶段和主裁签发，教学回归不直接写入定稿或答案表。
export async function signTeachingSamples({ users, accounts, pages }) {
  const { a,b,reviewer } = users
  for (let i=1;i<=10;i++) {
    const first = '第'+i+'份收据记载付款。'
    const text = first+'故确认相应款项已支付。'
    const version = i===10 ? await publishGuide(users,pages.manager) : 'v1.2'
    const round = await newRound(users,accounts,'课堂材料 '+i,text,version,
      {case_type:['原始判决书','指导性案例','参考案例'][i%3]})
    const labels = await publish(users,round,[{start:0,end:first.length},{start:first.length,end:text.length}])
    const base = labels[0].initial_draft.graph
    const unit_id = crypto.randomUUID()
    const spans = base.spans.map((s,j) => ({...s,kind:'proposition',label:j?'SM':'SF',unit_id}))
    const graph = { ...base,spans,units:[{id:unit_id,name:'A1'}] }
    await submitPair([a,b],labels,graph,false)
    const review = await currentReview(reviewer,round.id)
    const approved = await postDecision(reviewer,review,'approve-labels',{})
    assert.equal(approved.status,200,JSON.stringify(approved.body))
    const tasks = await Promise.all([a,b].map(async u => claim(u,await mine(u,round.id))))
    const relation = {id:crypto.randomUUID(),type:'S',unit_id,args:spans.map(s=>s.id)}
    const answer = { ...graph,relations:[relation] }
    await submitPair([a,b],tasks,answer,true)
    await sign(reviewer,round.id,answer)
  }
  console.log('通过：T10 十份不同合成材料逐份双人标注、主裁确认图示并签发')
}
