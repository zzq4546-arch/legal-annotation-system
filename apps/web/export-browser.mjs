import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { buffer } from 'node:stream/consumers'
import { writeFile } from 'node:fs/promises'
import { checkArchives } from './archive-browser.mjs'
import { click, see } from './draft-browser.mjs'
import { client, isolatedDatabase } from './workflow-api.mjs'

async function grant(pages) {
  const {manager,b} = pages
  await click(manager,'成员权限')
  await manager.locator('.row').filter({hasText:'annotator_b'}).getByRole('button').click()
  // M6-09B：同一“成员权限”页同时包含项目邀请面板（也有“导出”角色复选框），这里限定在成员权限表单内。
  await manager.locator('form').getByLabel('导出', { exact: true }).check()
  await click(manager,'保存权限')
  await see(manager,'annotator_b 的权限已保存。')
  await b.evaluate(() => window.dispatchEvent(new Event('focus')))
  await click(b,'定稿下载')
}

async function download(page,id,excel=false) {
  const extension = excel ? '.xlsx' : '.json'
  const suffix = excel ? '/export.xlsx' : '/export'
  const pending = page.waitForEvent('download')
  const response = page.waitForResponse(r => r.url().endsWith('/results/'+id+suffix))
  await page.locator('article').filter({hasText:id}).getByRole('button',{name:excel ? '下载 Excel' : '下载 JSON'}).click()
  const reply = await response
  assert.equal(reply.status(),200)
  assert.equal(reply.headers()['cache-control'],'no-store')
  if (excel) assert.equal(reply.headers()['content-type'],'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  else assert.match(reply.headers()['content-type'],/^application\/json/)
  const file = await pending
  assert.equal(file.suggestedFilename(),'result-'+id+extension)
  assert.ok(reply.headers()['content-disposition'].includes(file.suggestedFilename()))
  return buffer(await file.createReadStream())
}

function verifyContents(bytes,review,result,work) {
  const data = JSON.parse(bytes)
  const {document,inputs,source_map,candidate} = review
  const {guide_version_id,rules_sha256,version} = data.guide
  assert.equal(guide_version_id,work.guide_version_id)
  assert.equal(version,'v1.2')
  assert.match(rules_sha256,/^[0-9a-f]{64}$/)
  const ids = inputs.map(i => i.submission_id)
  assert.deepEqual(Object.keys(source_map).sort(),[...ids].sort())
  const segment = review.impact.find(i => i.phase==='RELATING').segment_set_id
  assert.deepEqual(data,{export_version:'1.0',result,document,guide:{guide_version_id,version,rules_sha256},
    segment_set_id:segment,source_submission_ids:ids,source_map,...candidate})
  assert.ok(data.graph.relations.length>0)
  assert.equal(data.document.offset_unit,'utf16')
}

async function figures(page,id,graph) {
  const row = page.locator('article').filter({hasText:id})
  await row.getByRole('button',{name:'预览与下载图示'}).click()
  const unit = graph.relations[0].unit_id
  await row.getByLabel('图示范围').selectOption(unit)
  const preview = row.getByRole('img',{name:'定稿论证图'})
  const nodes = await preview.locator('[data-node]').evaluateAll(items => items.map(n => n.dataset.node))
  assert.ok(nodes.includes(graph.relations[0].id))
  const arrows = await preview.locator('line[marker-end]').count()
  assert.ok(arrows>0)
  for (const format of ['svg','png','jpg']) {
    const pending = page.waitForEvent('download')
    const check = page.waitForResponse(r => r.url().endsWith('/results/'+id+'/figures/'+unit+'/'+format))
    await row.getByRole('button',{name:'下载 '+format.toUpperCase()}).click()
    assert.equal((await check).status(),200)
    const file = await pending
    assert.equal(file.suggestedFilename(),'result-'+id+'-'+unit+'.'+format)
    const data = await buffer(await file.createReadStream())
    if (format==='svg') {
      const svg = data.toString()
      assert.equal(svg.match(/marker-end=/g)?.length,arrows)
      for (const node of nodes) assert.ok(svg.includes(node))
      assert.doesNotMatch(svg,/data-handle|<script|<foreignObject/)
    } else if (format==='png') assert.equal(data.readUInt32BE(0),0x89504e47)
    else assert.equal(data.readUInt16BE(0),0xffd8)
    const type = {svg:'svg+xml',png:'png',jpg:'jpeg'}[format]
    const painted = await page.evaluate(async src => {
      const img = new Image()
      img.src = src
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = img.width
      canvas.height = img.height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img,0,0)
      const pixels = ctx.getImageData(0,0,img.width,img.height).data
      return pixels.some((v,i) => i%4===0 && v<150 && pixels[i+3]>200)
    },'data:image/'+type+';base64,'+data.toString('base64'))
    assert.ok(painted,'图片没有可见图元 '+format)
  }
}

async function audit(accounts,work,bytes,excel) {
  const db = await isolatedDatabase()
  try {
    const {rows} = await db.query(`
      SELECT actor_id,details FROM audit_events WHERE work_item_id=$1 AND action='RESULT_EXPORTED'`,[work.work_item_id])
    const details = {result_id:work.result_id,export_version:'1.0',size_bytes:bytes.length,
      sha256:createHash('sha256').update(bytes).digest('hex')}
    const expected = {actor_id:accounts['annotator_b.id'],details}
    const workbook = {actor_id:expected.actor_id,details:{result_id:work.result_id,export_version:'xlsx-1.0',
      size_bytes:excel.length,sha256:createHash('sha256').update(excel).digest('hex')}}
    assert.deepEqual(rows.filter(r => r.details.export_version==='xlsx-1.0'),[workbook])
    assert.deepEqual(rows.filter(r => r.details.export_version!=='xlsx-1.0'),[expected,expected,expected])
  } finally { await db.end() }
}

export async function checkExport({base,accounts,pages,users,labels}) {
  const {manager,reviewer,a,b} = users
  // 使用经过退回、重交、跨版采纳和重标的定稿，确保来源没有指向被替换的提交。
  const work = await reviewer.get('/work-items/'+labels.id)
  const review = await reviewer.get('/reviews/'+work.current_review_id)
  const path = '/results/'+work.result_id
  const url = path+'/export'
  for (const user of [manager,reviewer,a,b]) await user.get(url,403)
  await b.get(url+'.xlsx',403)
  await b.get('/results',403)
  await grant(pages)
  const page = await b.get('/results?limit=1')
  assert.equal(page.items.length,1)
  assert.ok(page.next_cursor)
  const result = await b.get(path)
  await b.get('/results/'+randomUUID()+'/export',404)
  // 在第二个项目仅授予导出能力，确认即使两侧都获授权，也不能拿一个项目的路径读取另一个项目的定稿。
  const me = await (await pages.a.request.get(base+'/api/v1/me')).json()
  const other = me.projects.find(p => p.name==='独立项目').project_id
  await client(base,other,pages.a).write('/members',{login:'annotator_b',previous:[],capabilities:['EXPORT']},200,undefined,'PUT')
  const foreign = client(base,other,pages.b)
  assert.deepEqual((await foreign.get('/results')).items,[])
  await foreign.get(url,404)
  await foreign.get(url+'.xlsx',404)
  const head = await pages.b.request.head(base+'/api/v1/projects/'+accounts.project+url)
  assert.equal(head.status(),200)
  const bytes = await download(pages.b,work.result_id)
  verifyContents(bytes,review,result,work)
  if (process.env.M1_TEST_DB==='isolated') await writeFile('../../.local/export.example.json',bytes)
  const second = await pages.b.request.get(base+'/api/v1/projects/'+accounts.project+url)
  assert.deepEqual(await second.body(),bytes)
  const excelHead = await pages.b.request.head(base+'/api/v1/projects/'+accounts.project+url+'.xlsx')
  assert.equal(excelHead.status(),200)
  const excel = await download(pages.b,work.result_id,true)
  assert.equal(excel.readUInt32BE(0),0x504b0304)
  if (process.env.M1_TEST_DB==='isolated') await writeFile('../../.local/export.example.xlsx',excel)
  await figures(pages.b,work.result_id,review.candidate.graph)
  const archive = await checkArchives({base,accounts,pages,users,foreign,source:JSON.parse(bytes),excel})
  await manager.write('/members',{login:'annotator_b',previous:['ANNOTATE','EXPORT'],capabilities:['ANNOTATE']},200,undefined,'PUT')
  await b.get(url,401)
  await b.get('/exports/'+archive+'/download',401)
  await b.get('/downloads',401)
  await b.get(url+'.xlsx',401)
  const stale = await pages.b.request.head(base+'/api/v1/projects/'+accounts.project+url)
  assert.equal(stale.status(),401)
  await b.get('/results',401)
  await a.get(url,403)
  await audit(accounts,work,bytes,excel)
  console.log('通过：M4-07 定稿 Excel、按单元 SVG / PNG / JPG 下载与解码、权限和摘要')
  console.log('通过：T14 项目导出授权、真实 JSON 下载、重交后来源、重复发放摘要、撤权及审计')
}
