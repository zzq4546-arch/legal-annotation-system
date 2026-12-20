import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { checkFeedback } from './feedback-browser.mjs'
import { begin, checkAttempts, enroll } from './practice-browser.mjs'
import { client } from './workflow-api.mjs'

const click = (page, name) => page.getByRole('button', { name, exact: true }).first().click()
const time = ms => new Date(Date.now() + ms).toISOString()
const read = async (page, path, status = 200) => {
  const response = await page.request.get(process.env.LOCAL_WEB_URL + '/api/v1/practice' + path)
  assert.equal(response.status(), status, path)
  assert.match(response.headers()['cache-control'], /no-store/)
  return response.json()
}

async function publishInBrowser(page, room, results) {
  await click(page, '发布样例')
  await page.getByLabel('发布班级').selectOption(room.class_id)
  await click(page, '预览练习材料')
  const text = await page.getByLabel('练习正文').textContent()
  for (const id of results) await page.locator('input[value="' + id + '"]').check()
  await page.getByLabel('练习名称').fill('说理练习')
  await page.getByLabel('开放时间').fill(localDate(-3600000))
  await page.getByLabel('截止时间').fill(localDate(86400000))
  const sent = Promise.withResolvers()
  await page.route('**/examples', async route => {
    const response = await route.fetch()
    assert.equal(response.status(), 201)
    sent.resolve(await response.json())
    await route.abort()
  }, { times: 1 })
  page.once('dialog', d => d.accept())
  await click(page, '确认发布练习')
  await click(page, '用原请求确认发布结果')
  await page.getByText('已向「秋季一班」发布 2 份练习。').waitFor()
  await page.getByText('说理练习 · 1', {exact:true}).waitFor()
  return { text, batch: await sent.promise }
}

function localDate(ms) {
  const value = new Date(Date.now() + ms)
  return new Date(value.getTime() - value.getTimezoneOffset()*60000).toISOString().slice(0,16)
}

async function checkWindow(teacher, room, results, student, db) {
  const form = { title: '等待开放', class_id: room.class_id, result_ids: results,
    opens_at: time(86400000), closes_at: time(172800000), release_policy: 'AFTER_CLOSE' }
  const publish = (data, status, key=randomUUID()) => teacher.write('/examples',data,status,key)
  await publish({...form, class_id: randomUUID()},404)
  await publish({...form, result_ids: [results[0],randomUUID()]},404)
  assert.equal((await db.query('SELECT * FROM examples')).rowCount,0)
  await publish({...form, result_ids: Array(11).fill(results[0])},422)
  await publish({...form, result_ids: [results[0],results[0]]},422)
  await publish({...form, closes_at:form.opens_at},422)
  await publish({...form, opens_at:time(-20000), closes_at:time(-10000)},422)
  const key = randomUUID()
  await publish({...form,retry_limit:-1},422)
  await publish({...form,retry_limit:1.5},400)
  const future = await publish(form,201,key)
  assert.deepEqual(await publish({...form,retry_limit:null},200,key),future)
  await publish({...form,retry_limit:1},409,key)
  assert.deepEqual(await publish(form,200,key),future)
  await publish({...form,title:'复用'},409,key)
  await read(student,'/examples/'+future.example_ids[0],404)
  const short = await publish({...form, title:'短练习', opens_at:time(-60000), closes_at:time(1600)},201)
  await read(student,'/examples/'+short.example_ids[0])
  return short.example_ids[0]
}

export async function checkExamples(context) {
  const { base, accounts, admin, room, students, db, signIn } = context
  const permissions = capabilities => admin.write('/members',
    {login:'annotator_a',previous:['ANNOTATE'],capabilities},200,undefined,'PUT')
  await permissions(['ANNOTATE','TEACH','PUBLISH_EXAMPLES'])
  const page = await signIn('annotator_a')
  const teacher = client(base,accounts.project,page)
  await teacher.get('/results',403)
  const results = (await teacher.get('/example-sources')).items.slice(0,2).map(r=>r.result_id)
  assert.equal(results.length,2)
  const [student,device] = students
  const closed = await checkWindow(teacher,room,results,student,db)
  await enroll(teacher,room,'annotator_b',true)
  const { text,batch } = await publishInBrowser(page,room,results)
  const path = '/classes/'+room.class_id+'/examples'
  const detail = '/examples/'+batch.example_ids[0]
  const outsider = await signIn('annotator_b')
  const lateStudent = await signIn('reviewer')
  await read(lateStudent,detail,404)
  assert.deepEqual((await read(lateStudent,path)).items,[])
  await enroll(teacher,room,'reviewer',true)
  await read(lateStudent,detail,404)
  assert.ok(!(await read(lateStudent,path)).items.some(item=>batch.example_ids.includes(item.example_id)))
  await begin(lateStudent,batch.example_ids[0],404)
  await enroll(teacher,room,'reviewer',false)
  const data = await read(student,detail)
  assert.deepEqual(Object.keys(data).sort(),['guide_content','guide_version','text'])
  assert.equal(data.text,text)
  const rows = await db.query(`SELECT a.result_id, a.graph=f.graph AND a.layout=f.layout AS identical
    FROM examples x JOIN example_answers a ON a.example_id=x.id JOIN final_results f ON f.id=a.result_id
    WHERE batch_id=$1 ORDER BY position`,[batch.batch_id])
  assert.deepEqual(rows.rows,results.map(result_id=>({result_id,identical:true})))
  await student.reload()
  await click(student,'班级练习')
  await student.getByText('说理练习 · 1',{exact:true}).waitFor()
  const list = (await read(device,path)).items
  assert.equal(list.length,6)
  for (const item of list) {
    assert.deepEqual(Object.keys(item).sort(),
      ['availability','closes_at','example_id','opens_at','release_policy','retry_limit','short_practice','title'])
    assert.equal(item.short_practice,false)
  }
  const end = list.find(item=>item.example_id===closed).closes_at
  await new Promise(resolve=>setTimeout(resolve,Math.max(0,Date.parse(end)-Date.now()+50)))
  await read(student,'/examples/'+closed,404)
  await click(student.locator('.row').filter({hasText:'说理练习 · 1'}),'打开练习')
  assert.equal(await student.getByLabel('练习正文').textContent(),text)
  await checkAttempts({ ...context, teacher, outsider, batch, closed, text })
  // 退班后再入班会推进名单版本，下次发布前重新读取当前名单。
  await page.reload()
  await click(page,'发布样例')
  await page.getByLabel('发布班级').selectOption(room.class_id)
  const submitted = await checkFeedback({ ...context, teacher, page, batch, outsider })
  await admin.write('/members',{login:'annotator_a',previous:['ANNOTATE','TEACH','PUBLISH_EXAMPLES'],
    capabilities:['ANNOTATE','TEACH']},200,undefined,'PUT')
  await teacher.get('/example-sources',401)
  await read(device,detail,404)
  await read(device,'/attempts/'+submitted+'/feedback',404)
  console.log('通过：T10 批量样例、快照、整批回滚、发布断网重试、跨班隔离、未开放与截止、答案隔离和撤权')
}
