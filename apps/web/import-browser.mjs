import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { client } from './workflow-api.mjs'

const fixture = name => ({ name, mimeType:'application/octet-stream',
  buffer:readFileSync('../api/target/test-documents/'+name) })
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const button = (page,name) => page.getByRole('button',{name,exact:true})
const click = (page,name) => button(page,name).click()

async function preview(page,file) {
  await page.locator('input[type=file]').setInputFiles(file)
  const received = page.waitForResponse(r=>r.url().endsWith('/documents/preview'))
  await click(page,'预览正文')
  const response = await received
  const body = await response.json()
  assert.equal(response.status(),200,body.message)
  assert.equal(body.original_sha256,hash(file.buffer))
  assert.equal(body.extraction_sha256,hash(body.text))
  await page.getByLabel('预览原文').waitFor()
  return body
}

async function freeze(page) {
  const received = page.waitForResponse(r=>r.url().endsWith('/documents') && r.request().method()==='POST')
  await click(page,'确认并冻结')
  const response = await received
  const body = await response.json()
  assert.equal(response.status(),201,body.message)
  await page.getByText('正文与范围已冻结').waitFor()
  return body
}

async function checkDocx(page,manager,peer,other) {
  const file = fixture('paragraphs.docx')
  const initial = await preview(page,file)
  assert.equal(initial.duplicate,null)
  assert.equal(await page.locator('mark').innerText(),'本院认为，\t 文本甲。\n表格乙。')
  await page.getByLabel('原件定位').selectOption('2')
  assert.equal(await page.getByLabel('初始提取稿').innerText(),'表格乙。')
  const text = initial.text.replace('案首','补录案首')
  await page.getByLabel('预览原文').fill(text)
  assert.ok(await button(page,'确认并冻结').isDisabled())
  await page.getByRole('button',{name:/本院认为 · /}).click()
  const doc = await freeze(page)
  assert.equal(doc.text,text)
  assert.equal(doc.text_sha256,hash(text))
  assert.deepEqual(doc.reasoning_span,{start:7,end:text.indexOf('\n判决如下')})
  const path = '/documents/'+doc.document_version_id
  await peer.get(path+'/original',403)
  await peer.get(path+'/extraction',403)
  await other.get(path+'/original',404)
  await other.get(path+'/extraction',404)
  assert.equal((await manager.get(path+'/extraction')).text,initial.text)
  await click(page,'核对提取稿')
  await page.getByText(/正文经过人工校正/).waitFor()
  const saved = page.waitForEvent('download')
  await click(page,'下载原件')
  const download = await saved
  assert.match(download.suggestedFilename(),/\.docx$/)
  assert.deepEqual(readFileSync(await download.path()),file.buffer)
  await click(page,'导入新文书')
  const again = await preview(page,file)
  assert.equal(again.duplicate.document_version_id,doc.document_version_id)
  await click(page,'查看已有版本')
  await page.getByText('正文与范围已冻结').waitFor()
  await click(page,'导入新文书')
}

async function checkPdf(page,manager) {
  const file = fixture('pages.pdf')
  const source = await preview(page,file)
  assert.equal(source.text,'First page\n\nThird page')
  assert.equal(source.locations[2].start,12)
  const data = { file,title:'三页材料',original_sha256:source.original_sha256,
    extraction_sha256:source.extraction_sha256,reasoning_start:'12',reasoning_end:'22' }
  const key = randomUUID()
  const save = (fields,status) => manager.write('/documents',{...data,...fields},status,key)
  await save({extraction_sha256:'0'.repeat(64)},409)
  const doc = await save({},201)
  assert.deepEqual(await save({},200),doc)
  await save({corrected_text:'First page\n\nThird PAGE'},409)
  await click(page,'取消预览')
  const blank = await preview(page,fixture('blank.pdf'))
  assert.equal(blank.suggested_reasoning_span,null)
  assert.ok(await button(page,'确认并冻结').isDisabled())
  await page.getByText(/没有可用文字/).waitFor()
  await page.getByLabel('预览原文').fill('手工录入🙂')
  await click(page,'选择全文')
  const manual = await freeze(page)
  assert.equal(manual.text,'手工录入🙂')
  assert.equal(manual.original_sha256,blank.original_sha256)
  assert.equal((await manager.get('/documents/'+manual.document_version_id+'/extraction')).text,'')
}

export async function checkImports(base,accounts,page,annotator) {
  page.setDefaultTimeout(30000)
  const manager = client(base,accounts.project,page)
  const peer = client(base,accounts.project,annotator)
  const me = await (await annotator.request.get(base+'/api/v1/me')).json()
  const foreign = client(base,me.projects.find(item=>item.name==='独立项目').project_id,annotator)
  for (const name of ['old.doc','wrong.docx','wrong.pdf','bad.txt']) {
    const file = {...fixture('pages.pdf'),name}
    if (name==='wrong.pdf') file.buffer = Buffer.from('%PDF-broken')
    await manager.write('/documents/preview',{file},415)
  }
  const truncated = fixture('paragraphs.docx')
  truncated.buffer = truncated.buffer.subarray(0,-22)
  await manager.write('/documents/preview',{file:truncated},415)
  const legacy = {text:'原始🙂正文'}
  const oldPreview = await manager.write('/documents/preview',legacy,200)
  const form = {...legacy,title:'旧客户端',original_sha256:oldPreview.original_sha256,reasoning_start:'0',reasoning_end:'6'}
  const key = randomUUID()
  const prior = await manager.write('/documents',form,201,key)
  const current = {...form,extraction_sha256:oldPreview.extraction_sha256}
  assert.deepEqual(await manager.write('/documents',current,200,key),prior)
  await manager.write('/documents',{...current,corrected_text:'校对🙂正文'},409,key)
  await checkDocx(page,manager,peer,foreign)
  await checkPdf(page,manager)
  await page.context().close()
  console.log('通过：M4-05 DOCX 正文与表格、PDF 空页与人工录入、校正重选、重传摘要、重复提示、原件逐字节下载与项目隔离')
}
