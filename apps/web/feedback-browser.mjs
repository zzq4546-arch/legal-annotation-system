import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { begin, load, localDate, request, write } from './practice-browser.mjs'

const click = (page,name) => page.getByRole('button',{name,exact:true}).click()
const see = (page,text) => page.getByText(text,{exact:true}).first().waitFor()
const history = async (student,example) => (await request(student,'examples/'+example+'/history',200)).body.items
const feedback = async (student,id,status=200) => (await request(student,'attempts/'+id+'/feedback',status)).body
const retry = (student,id,status) => request(student,'attempts/'+id+'/retry',status,'POST')
const submit = (student,id,tag,status,confirmed=true) =>
  request(student,'attempts/'+id+'/submit',status,'POST',{diagram_confirmed:confirmed},tag)

function answer({text,graph}, different) {
  const split = text.indexOf('。')+1
  const unit_id = randomUUID()
  const spans = [
    { start:0,end:split,label:different?'GF':'SF' },
    { start:split,end:text.length,label:'SM' },
  ].map(s=>({...s,id:randomUUID(),kind:'proposition',unit_id}))
  const args = spans.map(s=>s.id)
  const relation = { id:randomUUID(),type:'S',unit_id,args:different?args.reverse():args }
  return { text,layout:{},graph:{...graph,units:[{id:unit_id,name:'A1'}],spans,relations:[relation]} }
}

async function prepare(student,example,different=false) {
  const id = (await begin(student,example,201)).body.attempt_id
  const initial = await load(student,id)
  await feedback(student,id,404)
  const data = answer(initial.body,different)
  const saved = await write(student,id,initial.tag,data,200)
  return {id,tag:saved.tag,initial,data}
}

async function publishTen({page,teacher}) {
  const results = (await teacher.get('/example-sources')).items.slice(0,10)
  assert.equal(new Set(results.map(r=>r.result_id)).size,10)
  for (const result of results) await page.locator('input[value="'+result.result_id+'"]').check()
  await page.getByLabel('练习名称').fill('十题')
  // 标注员页面使用冻结时钟，发布窗口须以服务器所在的真实时间为准。
  await page.getByLabel('开放时间').fill(localDate(-3600000))
  await page.getByLabel('截止时间').fill(localDate(86400000))
  await page.getByLabel('允许重试次数').fill('1')
  const sent = page.waitForResponse(r=>r.url().endsWith('/examples') && r.request().method()==='POST')
  page.once('dialog',d=>d.accept())
  await click(page,'确认发布练习')
  const response = await sent
  const body = await response.json()
  assert.equal(response.status(),201,body.message)
  const { example_ids } = body
  assert.equal(example_ids.length,10)
  await see(page,'十题 · 10')
  return example_ids
}

async function submitInBrowser(student,teacherPage,id) {
  await student.reload()
  await click(student.getByRole('article').filter({hasText:'秋季一班'}),'班级练习')
  await click(student.locator('.row').filter({hasText:'十题 · 10'}),'打开练习')
  await click(student,'开始或继续练习')
  await click(student,'关系与图示')
  await student.getByLabel(/已核对当前图示/).check()
  await student.route('**/attempts/'+id+'/submit',async route=>{
    assert.equal((await route.fetch()).status(),201)
    await route.abort()
  },{times:1})
  await click(student,'提交练习')
  await click(student,'确认提交')
  await click(student,'核对交卷结果')
  await click(student,'查看反馈')
  await see(student,'标准答案')
  await student.getByLabel('申请复核').fill('请复核第一处标签')
  const requested = student.waitForResponse(r=>r.url().endsWith('/'+id+'/review-requests'))
  await click(student,'申请复核')
  assert.equal((await requested).status(),204)
  await student.locator('.reading').filter({hasText:'请复核第一处标签'}).waitFor()
  const article = teacherPage.getByRole('article').filter({hasText:'十题 · 10'})
  await click(article,'查看班级反馈')
  await click(article.locator('.row').filter({hasText:'待复核'}),'查看答卷')
  await see(article,'请复核第一处标签')
  await article.getByLabel('添加评语').fill('已复核，请核对方向')
  const sent = teacherPage.waitForResponse(r=>r.url().endsWith('/'+id+'/notes'))
  await click(article,'添加评语')
  const receipt = await sent
  assert.equal(receipt.status(),204,await receipt.text())
  await article.locator('.reading').filter({hasText:'已复核，请核对方向'}).waitFor()
  const refreshed = student.waitForResponse(r=>r.url().endsWith('/'+id+'/feedback'))
  await click(student,'刷新答卷')
  const report = await (await refreshed).json()
  assert.deepEqual(report.messages.map(m=>m.text),['请复核第一处标签','已复核，请核对方向'])
  await student.locator('.reading').filter({hasText:'已复核，请核对方向'}).waitFor()
}

async function checkLimited(student,peer,example,{id,tag,data}) {
  await write(student,id,tag,data,409)
  await begin(student,example,409)
  await retry(peer,id,404)
  const pair = await Promise.all([1,2].map(()=>retry(student,id,[200,201])))
  assert.deepEqual(pair.map(r=>r.status).sort(),[200,201])
  assert.deepEqual(pair[0].body,pair[1].body)
  const next = pair[0].body.attempt_id
  const fresh = await load(student,next)
  assert.equal(fresh.body.text,data.text)
  assert.deepEqual(fresh.body.graph.spans,[])
  await retry(student,next,409)
  await submit(student,next,fresh.tag,422)
  const stored = await write(student,next,fresh.tag,data,200)
  await submit(student,next,stored.tag,201)
  await retry(student,next,409)
  assert.equal((await retry(student,id,200)).body.attempt_id,next)
  assert.deepEqual((await history(student,example)).map(r=>r.attempt_no),[2,1])
  assert.equal((await feedback(student,id)).messages.length,2)
}

async function checkTen(context,examples) {
  const { students:[peer,student], outsider, page, teacher, admin } = context
  const texts = new Set()
  for (const example of examples) {
    const mine = await prepare(student,example,true)
    const other = await prepare(peer,example)
    texts.add(mine.data.text)
    const {id,tag,initial} = mine
    await submit(student,id,initial.tag,412)
    await submit(student,id,tag,422,false)
    await submit(peer,id,tag,404)
    await teacher.get('/practice-submissions/'+id,404)
    const pair = await Promise.all([peer,outsider].map(p=>submit(p,other.id,other.tag,[200,201])))
    assert.deepEqual(pair.map(r=>r.status).sort(),[200,201])
    assert.deepEqual(pair[0].body,pair[1].body)
    const report = await feedback(outsider,other.id)
    assert.equal(report.standard.document_version_id,example)
    assert.equal(report.standard.guide_version_id,example)
    assert.equal(report.comparison.length,3)
    assert.ok(report.comparison.every(r=>r.differences.length===0))
    await feedback(student,other.id,404)
    if (example===examples.at(-1)) await submitInBrowser(student,page,id)
    else await submit(student,id,tag,201)
    const differences = (await feedback(student,id)).comparison.flatMap(r=>r.differences)
    assert.ok(differences.includes('LABEL') && differences.includes('DIRECTION'))
    assert.deepEqual((await history(peer,example)).map(r=>r.attempt_id),[other.id])
    await feedback(peer,id,404)
    await admin.get('/practice-submissions/'+id,403)
    const rows = (await teacher.get('/examples/'+example+'/submissions')).items
    assert.equal(rows.length,2)
    assert.ok(rows.every(r=>!r.needs_reply))
    if (example===examples.at(-1)) await checkLimited(student,peer,example,mine)
  }
  assert.equal(texts.size,10)
}

async function checkManual({students:[peer,student],batch,teacher}) {
  const example = batch.example_ids[0]
  const [entry] = await history(student,example)
  const id = entry.attempt_id
  const before = await load(student,id)
  await submit(student,id,before.tag,201)
  const report = await feedback(student,id)
  assert.equal(report.standard,null)
  assert.deepEqual(report.comparison,[])
  assert.ok((await teacher.get('/practice-submissions/'+id)).standard)
  await feedback(peer,id,404)
  let previous = id
  for (const number of [2,3]) {
    const next = (await retry(student,previous,201)).body.attempt_id
    const fresh = await load(student,next)
    assert.equal(fresh.body.attempt_no,number)
    assert.equal(fresh.body.text,report.original)
    assert.equal(fresh.body.manual_only,false)
    const saved = await write(student,next,fresh.tag,answer(fresh.body,false),200)
    await submit(student,next,saved.tag,201)
    previous = next
  }
  assert.equal((await feedback(student,id)).text,before.body.text)
  return id
}

async function checkDeadline({students:[peer,student],teacher,room}) {
  const source = (await teacher.get('/example-sources')).items[0]
  const end = Date.now()+5000
  const form = {title:'等待截止',class_id:room.class_id,result_ids:[source.result_id],retry_limit:0,
    opens_at:new Date(Date.now()-60000).toISOString(),closes_at:new Date(end).toISOString(),release_policy:'AFTER_CLOSE'}
  const [example] = (await teacher.write('/examples',form,201,randomUUID())).example_ids
  const {id,tag} = await prepare(student,example)
  await submit(student,id,tag,201)
  await retry(student,id,409)
  const key = randomUUID()
  const note = (text,status) => teacher.write('/practice-submissions/'+id+'/notes',{text},status,key)
  await note('提前写好',204)
  await note('提前写好',204)
  await note('不同内容',409)
  assert.equal((await history(student,example))[0].released,false)
  await feedback(student,id,404)
  await request(student,'attempts/'+id+'/review-requests',404,'POST',{text:'尚未开放'},undefined,randomUUID())
  const {body} = await load(student,id)
  assert.ok(body.submitted_at)
  assert.ok(!('standard' in body || 'messages' in body || 'comparison' in body))
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,end-Date.now()+100)))
  await retry(student,id,404)
  await submit(student,id,tag,200)
  assert.equal((await history(student,example))[0].released,true)
  const report = await feedback(student,id)
  assert.deepEqual(report.messages.map(m=>m.text),['提前写好'])
  await feedback(peer,id,404)
}

export async function checkFeedback(context) {
  const examples = await publishTen(context)
  const submitted = await checkManual(context)
  await checkTen(context,examples)
  await checkDeadline(context)
  console.log('通过：T10 十份样例双人隔离、只读交卷、丢响应重发、到期开放、人工反馈、复核评语及不限、零次、限一次重试')
  return submitted
}
