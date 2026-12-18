import { checkLegacy } from './legacy-browser.mjs'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import { buffer } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { isolatedDatabase } from './workflow-api.mjs'

const sha = data => createHash('sha256').update(data).digest('hex')

// 只读取测试刚下载的 JDK ZIP，按中央目录取字节，不解压到磁盘。
function unpack(bytes) {
  const files = new Map()
  const end = bytes.length-22
  assert.equal(bytes.readUInt32LE(end),0x06054b50)
  let entry = bytes.readUInt32LE(end+16)
  for (let i=0;i<bytes.readUInt16LE(end+10);i++) {
    assert.equal(bytes.readUInt32LE(entry),0x02014b50)
    const length = bytes.readUInt16LE(entry+28)
    const name = bytes.toString('utf8',entry+46,entry+46+length)
    assert.ok(!files.has(name) && !name.includes('..') && !name.startsWith('/'))
    const local = bytes.readUInt32LE(entry+42)
    const start = local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28)
    const file = inflateRawSync(bytes.subarray(start,start+bytes.readUInt32LE(entry+20)))
    files.set(name,file)
    entry += 46+length+bytes.readUInt16LE(entry+30)+bytes.readUInt16LE(entry+32)
  }
  const manifest = JSON.parse(files.get('manifest.json'))
  assert.equal(manifest.format_version,'1.0')
  assert.deepEqual(manifest.files.map(f=>f.path),[...files.keys()].slice(0,-1))
  for (const item of manifest.files) {
    assert.equal(item.size_bytes,files.get(item.path).length)
    assert.equal(item.sha256,sha(files.get(item.path)))
  }
  return {manifest,files}
}

async function ready(b,id) {
  for (let i=0;i<100;i++) {
    const job = await b.get('/jobs/'+id)
    assert.notEqual(job.state,'FAILED',job.failure)
    if (job.state==='READY') return job
    await delay(500)
  }
  throw Error('归档超时')
}

async function training(b,source,page,root) {
  const id = source.result.result_id
  const input = {mode:'TRAINING',prefix:'../匿名:测试',result_ids:[id]}
  const submit = (data,status=202,key=randomUUID()) => b.write('/exports',data,status,key)
  await submit({...input,result_ids:[id,id]},422)
  await submit({...input,result_ids:[randomUUID()]},404)
  const key = randomUUID()
  const job = await submit(input,202,key)
  assert.equal((await submit(input,202,key)).id,job.id)
  await submit({...input,mode:'RESEARCH'},409,key)
  assert.equal(job.request.prefix,'匿名-测试')
  const info = await ready(b,job.id)
  const response = await page.request.get(root+'/exports/'+job.id+'/download')
  assert.equal(response.status(),200)
  const bytes = await response.body()
  assert.equal(sha(bytes),info.sha256)
  const {files,manifest} = unpack(bytes)
  assert.equal(manifest.mode,'TRAINING')
  assert.equal(files.size,2)
  const doc = manifest.items[0].document_version_id
  const view = JSON.parse(files.get('items/'+doc+'/training.json'))
  const all = JSON.stringify([manifest,view])
  for (const secret of [source.document.text,source.document.document_version_id,id,job.created_by,
    source.result.signed_by,source.guide.guide_version_id,...source.graph.spans.map(s=>s.id)]) assert.ok(!all.includes(secret))
  assert.equal(view.graph.spans.length,source.graph.spans.length)
  for (const [i,s] of view.graph.spans.entries()) {
    assert.equal(view.text.slice(s.start,s.end),'【片段】')
    const origin = source.graph.spans[i]
    assert.ok(view.offsets.some(m=>m.start===s.start && m.end===s.end && m.original_start===origin.start && m.original_end===origin.end))
  }
}

function research(data,source,excel,ids) {
  const {files,manifest} = unpack(data)
  assert.equal(manifest.mode,'RESEARCH')
  assert.deepEqual(manifest.items.map(r=>r.result_id),ids)
  const guide = 'guides/'+source.guide.guide_version_id+'/'
  const rules = files.get(guide+'rules.json')
  assert.equal(sha(rules),source.guide.rules_sha256)
  assert.equal(files.get(guide+'source.txt').toString(),JSON.parse(rules).content)
  const second = manifest.items[1].guide
  assert.notEqual(second.guide_version_id,source.guide.guide_version_id)
  const other = 'guides/'+second.guide_version_id+'/'
  assert.equal(sha(files.get(other+'rules.json')),second.rules_sha256)
  assert.deepEqual(files.get(other+'source.docx'),readFileSync('../api/target/test-documents/paragraphs.docx'))
  const dir = 'items/'+source.result.result_id+'/'
  for (const field of ['document','graph','layout']) assert.deepEqual(JSON.parse(files.get(dir+field+'.json')),source[field])
  const result = JSON.parse(files.get(dir+'result.json'))
  assert.deepEqual(result.source_map,source.source_map)
  assert.deepEqual(result.sources.map(s=>s.submission_id),source.source_submission_ids)
  assert.equal(result.segmentation_metric.passes,true)
  assert.deepEqual(files.get(dir+'data.xlsx'),excel)
  const stem = dir+'figures/'+source.graph.relations[0].unit_id
  assert.match(files.get(stem+'.svg').toString(),/<svg/)
  assert.equal(files.get(stem+'.png').readUInt32BE(),0x89504e47)
  assert.equal(files.get(stem+'.jpg').readUInt16BE(),0xffd8)
}

async function checkReimports({manager,a},page,data,ids) {
  const file = {name:'研究.zip',mimeType:'application/zip',buffer:data}
  const pre = '/reimports/preflight'
  await a.write(pre,{file},403)
  const damaged = Buffer.from(data)
  damaged[100] ^= 1
  const blocked = await manager.write(pre,{file:{...file,buffer:damaged}},200)
  assert.equal(blocked.id,null)
  assert.equal(blocked.items.at(-1).status,'BLOCKED')
  await page.getByRole('button',{name:'归档导入'}).click()
  await page.getByLabel('归档文件').setInputFiles(file)
  const waiting = page.waitForResponse(r=>r.url().endsWith(pre))
  await page.getByRole('button',{name:'开始预检'}).click()
  const report = await (await waiting).json()
  assert.ok(report.id,JSON.stringify(report))
  assert.equal(report.source_sha256,sha(data))
  assert.deepEqual(report.items.map(i=>i.source_id),ids)
  const stale = await manager.write(pre,{file},200)
  assert.equal((await manager.get('/reimports')).items.length,0)
  const commit = '/reimports/'+report.id+'/commit'
  await manager.write(commit,{digest:'wrong'},409)
  await a.write(commit,{digest:report.digest},403)
  const reply = page.waitForResponse(r=>r.url().endsWith(commit))
  await page.getByRole('button',{name:'确认导入新增样本'}).click()
  const saved = await (await reply).json()
  assert.equal(saved.length,ids.length,JSON.stringify(saved))
  assert.deepEqual(await manager.write(commit,{digest:report.digest},200),saved)
  await manager.write('/reimports/'+stale.id+'/commit',{digest:stale.digest},409)
  const again = await manager.write(pre,{file},200)
  assert.ok(again.items.every(i=>i.status==='DUPLICATE'),JSON.stringify(again))
  await a.get('/reimports/'+saved[0],403)
  const {files} = unpack(data)
  const types = new Set()
  for (const id of saved) {
    const sample = await manager.get('/reimports/'+id)
    const dir = 'items/'+sample.source_id+'/'
    for (const field of ['document','graph','layout']) assert.deepEqual(sample[field],JSON.parse(files.get(dir+field+'.json')))
    assert.deepEqual(sample.rules,JSON.parse(files.get('guides/'+sample.guide.guide_version_id+'/rules.json')))
    assert.deepEqual(sample.provenance,JSON.parse(files.get(dir+'result.json')))
    types.add(sample.document.metadata.case_type)
  }
  for (const type of ['原始判决书','指导性案例','参考案例']) assert.ok(types.has(type))
  await page.getByRole('button',{name:/查看样本/}).first().click()
  await page.getByText(/历史核对/).waitFor()
  console.log('通过：三类案例研究包往返、损坏拦截、重试、并发计划冲突、只读回查及项目权限')
}

export async function checkArchives({base,accounts,pages,users,foreign,source,excel}) {
  const {a,b,reviewer} = users
  const page = pages.b
  const root = base+'/api/v1/projects/'+accounts.project
  await a.get('/exports',403)
  await a.get('/downloads',403)
  await training(b,source,page,root)
  const path = '/work-items/'+source.result.work_item_id
  assert.equal((await reviewer.get(path)).stage,'FINALIZED')
  const ids = [source.result.result_id,...(await b.get('/results?limit=3')).items.map(r=>r.result_id)]
  await page.getByRole('button',{name:'批量归档'}).click()
  for (const id of ids) await page.locator('input[type=checkbox][data-result-id="'+id+'"]').check()
  await page.getByLabel('文件名前缀').fill('合成研究')
  const response = page.waitForResponse(r=>r.url().endsWith('/exports') && r.request().method()==='POST')
  await page.getByRole('button',{name:'生成 ZIP'}).click()
  const job = await ready(b,(await (await response).json()).id)
  assert.equal((await reviewer.get(path)).stage,'ARCHIVED')
  const link = '/exports/'+job.id+'/download'
  await foreign.get('/jobs/'+job.id,404)
  await foreign.get(link,404)
  await a.get(link,403)
  assert.equal((await page.request.head(root+link)).status(),200)
  const pending = page.waitForEvent('download')
  await page.locator('div.row').filter({hasText:job.id}).getByRole('button',{name:'下载 ZIP'}).click()
  const file = await pending
  assert.equal(file.suggestedFilename(),'合成研究-'+job.id+'.zip')
  const data = await buffer(await file.createReadStream())
  assert.equal(sha(data),job.sha256)
  research(data,source,excel,ids)
  assert.deepEqual(await (await page.request.get(root+link)).body(),data)
  await checkReimports(users,pages.manager,data,ids)
  await checkLegacy(users.manager,pages.manager)
  const previous = (await users.manager.get('/members')).items.find(m=>m.login==='manager').capabilities
  await users.manager.write('/members',{login:'manager',previous,capabilities:[...previous,'EXPORT']},200,undefined,'PUT')
  assert.deepEqual(await (await pages.manager.request.get(root+link)).body(),data)
  const history = (await b.get('/downloads')).items
  const issued = history.filter(r => r.archive_id===job.id)
  assert.equal(issued.length,3)
  assert.ok(issued.every(r => r.sha256===job.sha256))
  assert.equal(issued[0].actor_id,accounts['manager.id'])
  assert.ok(issued.slice(1).every(r=>r.actor_id===job.created_by))
  assert.equal(job.created_by,accounts['annotator_b.id'])
  assert.equal(history.filter(r=>/\.(svg|jpg|png)$/.test(r.filename)).length,3)
  await page.getByRole('button',{name:'下载记录'}).click()
  await page.getByText(file.suggestedFilename(),{exact:true}).first().waitFor()
  const db = await isolatedDatabase()
  try {
    const rows = await db.query("SELECT count(*)::int AS n FROM audit_events WHERE work_item_id=$1 AND action='ARCHIVED'",[source.result.work_item_id])
    assert.equal(rows.rows[0].n,1)
    const timed = await db.query(`
      INSERT INTO archive_jobs(project_id,created_by,mode,prefix,result_ids,state,progress,manifest,digest,content,finished_at,expires_at)
      SELECT project_id,created_by,mode,prefix,result_ids,state,progress,manifest,digest,content,finished_at,clock_timestamp()-interval '1 day'
      FROM archive_jobs WHERE id=$1 RETURNING id`,[job.id])
    const old = timed.rows[0].id
    assert.equal((await b.get('/jobs/'+old)).state,'EXPIRED')
    await b.get('/exports/'+old+'/download',409)
    const lost = await db.query(`
      INSERT INTO archive_jobs(project_id,created_by,mode,prefix,result_ids,state,lease_until)
      SELECT project_id,created_by,mode,prefix,result_ids,'RUNNING',clock_timestamp()-interval '5 minutes'
      FROM archive_jobs WHERE id=$1 RETURNING id`,[job.id])
    const expired = lost.rows[0].id
    let failed
    for (let i=0;i<20;i++) {
      failed = await b.get('/jobs/'+expired)
      if (failed.state==='FAILED') break
      await delay(250)
    }
    assert.equal(failed.state,'FAILED')
    await b.get('/exports/'+expired+'/download',409)
    const retry = await b.write('/exports',failed.request,202,randomUUID())
    assert.notEqual(retry.id,expired)
    await ready(b,retry.id)
    assert.equal((await b.get('/jobs/'+job.id)).sha256,job.sha256)
    assert.equal((await db.query("SELECT id FROM audit_events WHERE work_item_id=$1 AND action='ARCHIVED'",[source.result.work_item_id])).rowCount,1)
  } finally { await db.end() }
  console.log('通过：M4-08 匿名训练偏移、混合指南双定稿 ZIP、原件字节、超时重试、逐文件摘要、归档阶段、重复发放及权限')
  return job.id
}
