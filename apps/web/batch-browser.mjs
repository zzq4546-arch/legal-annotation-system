import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { client, isolatedDatabase } from './workflow-api.mjs'

const button = (page,name) => page.getByRole('button',{name,exact:true})
const click = (page,name) => button(page,name).click()
const row = (page,name) => page.locator('article').filter({hasText:name})
const file = (name,text) => ({name,mimeType:'application/octet-stream',buffer:Buffer.from(text)})
const content = '案首🙂\n本院认为，已付款。\n判决如下'
const accountsPair = accounts => [accounts['annotator_a.id'],accounts['annotator_b.id']]

async function upload(page) {
  await click(page,'批量导入')
  await page.getByLabel('批次名称').fill('十二月练习批次')
  await page.locator('input[name=files]').setInputFiles([
    file('一号.txt',content), file('损坏.pdf','%PDF-文档损坏'),
    file('重复.docx',readFileSync('../api/target/test-documents/paragraphs.docx')),
    file('四号.txt',content),
  ])
  const first = Promise.withResolvers()
  await page.route('**/imports',async route=>{
    if (route.request().method()!=='POST') return route.continue()
    const response = await route.fetch()
    assert.equal(response.status(),202,await response.text())
    first.resolve(await response.json())
    await route.abort()
  },{times:1})
  await click(page,'上传')
  await click(page,'用原请求确认上传结果')
  await page.getByText('已处理 4 / 4 · 失败 1 份').waitFor()
  return '/imports/'+(await first.promise).batch_id
}

async function waitFor(manager,path,position,state) {
  for (let i=0;i<120;i++) {
    const items = await manager.get(path)
    if (items[position].state===state) return items[position]
    await new Promise(resolve=>setTimeout(resolve,250))
  }
  assert.fail('未进入预期状态 '+state)
}

async function checkLease(db,manager,path,item) {
  // 仅隔离测试库注入失联的旧租约。后台接管后原票据不可再次发布。
  const token = randomUUID()
  await db.query(`UPDATE import_items SET state='RUNNING',extraction=NULL,
    lease_token=$1,lease_until=clock_timestamp()-interval '1 minute' WHERE id=$2`,[token,item.item_id])
  const recovered = await waitFor(manager,path,3,'READY')
  assert.equal(recovered.attempts,2)
  const stale = await db.query('UPDATE import_items SET failure=$1 WHERE id=$2 AND lease_token=$3',
    ['迟到回执',item.item_id,token])
  assert.equal(stale.rowCount,0)
  const cancel = path+'/items/'+item.item_id+'/cancel'
  await manager.write(cancel,{revision:1},200,randomUUID())
  await manager.get(path+'/items/'+item.item_id+'?revision=1',404)
  const key = randomUUID()
  const data = {item_id:item.item_id,revision:'1'}
  const started = await manager.write(path+'/retry',data,202,key)
  assert.deepEqual(await manager.write(path+'/retry',data,200,key),started)
  await manager.write(cancel,{revision:1},409,randomUUID())
  const ready = await waitFor(manager,path,3,'READY')
  assert.equal(ready.revision,2)
  await manager.get(path+'/items/'+item.item_id+'?revision=1',404)
}

async function correct(page) {
  await click(row(page,'损坏.pdf'),'重试此项')
  await row(page,'损坏.pdf').getByText(/第 2 版 · 本版解析 1 次/).waitFor({ state: 'attached' })
  await row(page,'损坏.pdf').getByText('解析记录').click()
  await row(page,'损坏.pdf').getByText(/第 2 版 · 本版解析 1 次/).waitFor()
  const failed = row(page,'损坏.pdf')
  await failed.locator('input[type=file]').setInputFiles(file('替换.txt','第二份文书'))
  await click(failed,'重试此项')
  await row(page,'替换.txt').getByText(/待校正/).waitFor()
  await click(row(page,'一号.txt'),'校正与确认')
  await page.getByLabel('案例类型（选填）').fill('合同')
  await page.getByLabel('预览原文').fill('增补'+content)
  assert.ok(await button(page,'确认并冻结').isDisabled())
  await page.getByRole('button',{name:/本院认为 · /}).click()
  await click(page,'确认并冻结')
  await row(page,'一号.txt').getByText(/已确认/).waitFor()
  await click(row(page,'重复.docx'),'校正与确认')
  await page.getByText(/核对已有版本/).click()
  page.once('dialog',d=>d.accept())
  await click(page,'复用此版本')
  await row(page,'重复.docx').getByText(/已确认/).waitFor()
}

async function confirm(manager,path,entry) {
  const root = path+'/items/'+entry.item_id
  const source = await manager.get(root+'?revision='+entry.revision)
  const data = {revision:entry.revision,title:entry.filename,case_type:'合同',case_number:null,
    original_sha256:source.original_sha256,extraction_sha256:source.extraction_sha256,
    corrected_text:null,reasoning_start:0,reasoning_end:source.utf16_length}
  const post = (input,status,key=randomUUID()) => manager.write(root+'/confirm',input,status,key)
  await post({...data,reasoning_end:999},422)
  const key = randomUUID()
  const pair = await Promise.all([post(data,[200,201],key),post(data,[200,201],key)])
  assert.deepEqual(pair[0],pair[1])
  await post({...data,title:'另一份'},409,key)
  await post(data,404)
}

async function checkReport(page,manager,path,db,id) {
  // 最后一次领取失联时应停止重试，保留失败原因。已换件成功的旧错误仍在报告中。
  await db.query(`UPDATE import_items SET state='RUNNING',extraction=NULL,attempts=4,
    lease_token=gen_random_uuid(),lease_until=clock_timestamp()-interval '1 minute' WHERE id=$1`,[id])
  const failed = await waitFor(manager,path,3,'FAILED')
  assert.equal(failed.attempts,4)
  const history = (await manager.get(path+'/failures')).items
  assert.deepEqual(history.map(f=>[f.position,f.revision,f.attempt]),[[2,1,1],[4,1,1],[2,2,1],[4,2,4]])
  await click(page,'查看失败报告')
  const saved = page.waitForEvent('download')
  await click(page,'下载失败报告')
  const report = JSON.parse(readFileSync(await (await saved).path(),'utf8'))
  assert.deepEqual(report.failures,history)
  assert.equal(report.batch_id,path.split('/').at(-1))
}

async function dispatch(page,manager,path,accounts,db) {
  const entries = await manager.get(path)
  const first = await manager.get('/documents/'+entries[0].document_version_id)
  assert.equal(first.reasoning_span.start,7)
  const guide = (await manager.get('/guides')).items.find(g=>g.version==='v1.2')
  const data = {title:'批试',item_ids:entries.map(e=>e.item_id),guide_version_id:guide.guide_version_id,
    lead_user_id:accounts['reviewer.id'],annotator_ids:accountsPair(accounts)}
  const send = (input,status) => manager.write(path+'/dispatch',input,status,randomUUID())
  const taskCount = async () => (await db.query('SELECT count(*) FROM tasks')).rows[0].count
  const before = await taskCount()
  await send({...data,lead_user_id:data.annotator_ids[0]},422)
  await send({...data,item_ids:[data.item_ids[0],randomUUID()]},404)
  assert.equal(await taskCount(),before)
  await click(page,'刷新进度')
  await row(page,'替换.txt').getByText(/已确认/).waitFor()
  await page.getByLabel('按案例类型筛选').selectOption({label:'合同'})
  await page.getByLabel('全选当前列表').check()
  await page.getByLabel('任务名称前缀').fill('批量测试')
  await page.getByLabel('指南版本').selectOption(guide.guide_version_id)
  for (const [label,login] of [['标注员甲','annotator_a'],['标注员乙','annotator_b'],['主裁','reviewer']]) {
    await page.getByLabel(label,{exact:true}).selectOption({label:login})
  }
  page.once('dialog',d=>d.accept())
  await page.route('**/dispatch',async route=>{
    assert.equal((await route.fetch()).status(),201)
    await route.abort()
  },{times:1})
  await click(page,'分派所选 2 份')
  await click(page,'用原请求确认批量分派结果')
  await button(row(page,'一号.txt'),'查看轮次').waitFor()
  const after = await manager.get(path)
  assert.deepEqual(after.map(x=>x.state),['ASSIGNED','ASSIGNED','CONFIRMED','READY'])
  assert.equal(Number(await taskCount()),Number(before)+2)
  await send({...data,item_ids:[data.item_ids[2],data.item_ids[0]]},409)
  assert.equal(Number(await taskCount()),Number(before)+2)
  for (const item of after.slice(0,2)) {
    const work = await manager.get('/work-items/'+item.work_item_id)
    assert.equal(work.stage,'PREPARING')
    assert.equal(work.document_version_id,item.document_version_id)
    assert.equal((await manager.get('/work-items/'+item.work_item_id+'/slots')).length,2)
  }
}

export async function checkBatch(base,accounts,page,annotator) {
  page.setDefaultTimeout(30000)
  const db = await isolatedDatabase()
  try {
    const manager = client(base,accounts.project,page)
    const denied = client(base,accounts.project,annotator)
    const path = await upload(page)
    assert.equal((await manager.get('/imports')).items.length,1)
    const entries = await manager.get(path)
    assert.deepEqual(entries.map(x=>x.state),['READY','FAILED','READY','READY'])
    assert.ok(entries[1].failure)
    assert.ok(entries.every(e=>!('text' in e || 'extraction' in e)))
    await denied.get(path,403)
    const me = await (await annotator.request.get(base+'/api/v1/me')).json()
    const other = client(base,me.projects.find(p=>p.name==='独立项目').project_id,annotator)
    await other.get(path,404)
    const endpoint = path+'/items/'+entries[0].item_id
    await other.get(endpoint+'?revision=1',404)
    await denied.get(endpoint+'/original?revision=1',403)
    await checkLease(db,manager,path,entries[3])
    await page.reload()
    // 路由保留项目空间：刷新后若仍在工作空间则不必也不能再点首页“进入项目”。
    const projectArticle = page.getByRole('article').filter({hasText:'法律论证试点项目'})
    await page.locator('.topbar, .rail, .mobile-bar').first().or(projectArticle).first().waitFor()
    if (await projectArticle.count()) await click(projectArticle, '进入项目')
    await click(page,'批量导入')
    await click(page,'查看进度')
    await correct(page)
    const replacement = (await manager.get(path))[1]
    assert.equal(replacement.revision,3)
    await confirm(manager,path,replacement)
    await dispatch(page,manager,path,accounts,db)
    await checkReport(page,manager,path,db,entries[3].item_id)
    assert.equal((await db.query('SELECT count(*)::int AS n FROM import_objects')).rows[0].n,1)
    console.log('通过：M4-06 混合批次、后台接管、撤销及换件、断网重试、确认与复用、项目隔离、按类型双人分派、整批回滚、租约耗尽与失败报告下载')
  } finally {
    await db.end()
    await page.context().close()
  }
}
