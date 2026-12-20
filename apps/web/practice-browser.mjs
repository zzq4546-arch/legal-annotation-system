import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const root = process.env.LOCAL_WEB_URL + '/api/v1'
const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
const see = (page, text) => page.getByText(text, { exact: true }).first().waitFor()
const copy = '甲🙂。乙。'

export function localDate(ms) {
  const value = new Date(Date.now() + ms)
  return new Date(value.getTime() - value.getTimezoneOffset()*60000).toISOString().slice(0,16)
}

export async function request(page, path, status, method = 'GET', data, tag, key) {
  const headers = {}
  if (method !== 'GET') headers['X-CSRF-Token'] = (await (await page.request.get(root+'/auth/csrf')).json()).token
  if (key) headers['Idempotency-Key'] = key
  if (tag) headers['If-Match'] = tag
  const response = await page.request.fetch(root+'/practice/'+path,{ method, data, headers })
  const body = response.status() === 204 ? null : await response.json()
  assert.ok([status].flat().includes(response.status()),method+' '+path+' 返回 '+response.status()+' '+(body?.message ?? ''))
  return { body, tag: response.headers().etag, status: response.status() }
}

export const begin = (page, example, status) => request(page,'examples/'+example+'/attempts',status,'POST')
export const write = (page, id, tag, body, status) => request(page,'attempts/'+id,status,'PUT',body,tag)
export const load = (page, id, status = 200) => request(page,'attempts/'+id,status)

async function edit(page) {
  await click(page,'开始或继续练习')
  await click(page,'修改副本正文')
  await page.getByLabel('个人副本正文').fill(copy)
  // PATCH 与 PUT 不能混用。只截掉首次服务器成功后的响应，检验改文也参与断线核对。
  await page.route('**/practice/attempts/*',async route => {
    assert.equal(route.request().method(),'PUT')
    assert.equal((await route.fetch()).status(),200)
    await route.abort()
  },{times:1})
  await click(page,'应用改文')
  await see(page,'已保存 · 第 2 版')
  await see(page,'上次保存的正文或区间无法可靠对应原文，需人工反馈。')
  for (const [start,end] of [[0,4],[4,6]]) {
    await page.getByLabel('起点',{exact:true}).fill(String(start))
    await page.getByLabel('终点（不含）').fill(String(end))
    await click(page,'添加区间')
  }
  await click(page,'要素')
  await page.getByLabel('区间 1 标签').selectOption('SF')
  await page.getByLabel('区间 2 标签').selectOption('SM')
  await click(page,'关系与图示')
  await page.getByLabel('参数 1').selectOption({index:1})
  await page.getByLabel('参数 2').selectOption({index:2})
  const saved = page.waitForResponse(r => r.url().includes('/practice/attempts/') && r.request().method()==='PUT'
    && r.request().postDataJSON().graph.relations.length===1)
  await click(page,'添加关系')
  const response = await saved
  const body = await response.json()
  assert.equal(response.status(),200,body.message)
  await see(page,'已保存 · 第 '+body.revision+' 版')
  return body
}

async function open(page, name) {
  await page.reload()
  await click(page.getByRole('article').filter({hasText:'秋季一班'}),'班级练习')
  await click(page.locator('.row').filter({hasText:name}),'打开练习')
  await click(page,'开始或继续练习')
  await see(page,'我的练习副本')
}

async function validation(page, id, tag, data) {
  const graph = structuredClone(data.graph)
  await write(page,id,undefined,data,428)
  await write(page,id,tag,{ ...data, student_id:randomUUID() },400)
  await write(page,id,tag,{ ...data, mapping:[] },400)
  await write(page,id,tag,{ ...data, graph:{...graph,guide_version_id:randomUUID()} },422)
  graph.spans[0].end = 2
  await write(page,id,tag,{ ...data, graph },422)
  graph.spans[0].end = 4
  Object.assign(graph.spans[0],{kind:'non_proposition',label:'JD',unit_id:null})
  await write(page,id,tag,{ ...data, graph },422)
  assert.equal((await load(page,id)).tag,tag)
}

export async function enroll(teacher, room, login, enrolled) {
  const path = '/classes/'+room.class_id+'/members'
  const {revision} = await teacher.get(path)
  await teacher.write(path,{login,enrolled,revision},200,undefined,'PUT')
}

export async function checkAttempts({ students, outsider, teacher, room, batch, db, text, closed, accounts }) {
  const [page, device] = students
  const [example, other] = batch.example_ids
  await begin(page,closed,404)
  const pair = await Promise.all([page,device].map(p=>begin(p,example,[200,201])))
  assert.deepEqual(pair.map(x=>x.status).sort(),[200,201])
  assert.deepEqual(pair[0].body,pair[1].body)
  const id = pair[0].body.attempt_id
  const saved = await edit(page)
  assert.equal(saved.attempt_id,id)
  assert.equal(saved.manual_only,true)
  assert.equal(saved.text,copy)
  assert.deepEqual(saved.graph.spans.map(s=>s.label),['SF','SM'])
  await open(device,'说理练习 · 1')
  await click(device,'关系与图示')
  await device.getByText(/R1 · S\(P1,P2\)/).waitFor()
  const current = await load(device,id)
  assert.deepEqual(current.body,saved)
  const data = {text:copy,graph:saved.graph,layout:saved.layout}
  await validation(device,id,current.tag,data)
  const second = (await begin(page,other,201)).body.attempt_id
  await write(page,second,current.tag,data,412)
  const peer = (await begin(outsider,example,201)).body.attempt_id
  assert.notEqual(peer,id)
  const pristine = (await load(outsider,peer)).body
  assert.equal(pristine.text,text)
  assert.deepEqual(pristine.graph.spans,[])
  await load(outsider,id,404)
  await write(outsider,id,current.tag,data,404)
  await load(page,peer,404)
  // 另一设备抢先保存，原页不得覆盖。最新版本以服务器回执为准。
  const fresh = await write(device,id,current.tag,{ ...data,layout:{review_note:'第二窗口'} },200)
  await write(page,id,current.tag,data,412)
  await click(page,'要素')
  page.once('dialog', dialog => dialog.accept())
  await page.getByLabel('区间 1 标签').selectOption('GF')
  await see(page,'其他窗口已保存新版本。本页修改仍在。')
  page.once('dialog', dialog => dialog.accept())
  await click(page,'采用最新版')
  await see(page,'已保存 · 第 '+fresh.body.revision+' 版')
  await click(page,'退出登录')
  await page.getByLabel('账号').fill('annotator_b')
  await page.getByLabel('密码').fill(accounts.annotator_b)
  await click(page,'登录')
  await see(page,'我的班级')
  await open(page,'说理练习 · 1')
  await see(page,'我的区间 · 0')
  assert.equal(await page.getByText(copy,{exact:true}).count(),0)
  await enroll(teacher,room,'outsider',false)
  await load(device,id,404)
  await write(device,id,fresh.tag,data,404)
  await enroll(teacher,room,'outsider',true)
  assert.deepEqual((await load(device,id)).body,fresh.body)
  const result = await db.query('SELECT body FROM examples WHERE id=$1',[example])
  assert.equal(result.rows[0].body,text)
  console.log('通过：T10 并发开始、改文断网恢复、切分标签关系、换会话续作、双窗口冲突、同浏览器换人、退班与跨账号拒绝')
}
