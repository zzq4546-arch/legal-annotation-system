// 在五账号验收末尾创建独立的 T03 轮次。复用已确认 v1.2 的两个标注账号。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { client } from './workflow-api.mjs'
import { button, click, see, saved, openEditor } from './draft-browser.mjs'

const sample = JSON.parse(readFileSync(new URL('../api/src/test/resources/segmentation-t03.json', import.meta.url)))
const original = page => page.getByRole('region', { name: '文书原文' })
const ids = page => page.locator('.segment-row').evaluateAll(rows => rows.map(row => row.id.slice(6)))

async function createTask(manager, accounts) {
  const { text, reasoning_span: bounds } = sample
  const preview = await manager.write('/documents/preview', { text }, 200)
  const doc = await manager.write('/documents', {
    title: '切分练习', text, original_sha256: preview.original_sha256,
    reasoning_start: String(bounds.start), reasoning_end: String(bounds.end),
  }, 201, crypto.randomUUID())
  assert.equal(doc.text, text)
  const guide = (await manager.get('/guides')).items.find(item => item.version === 'v1.2')
  const work = await manager.write('/tasks', {
    title: '切分练习', document_version_id: doc.document_version_id, guide_version_id: guide.guide_version_id,
    lead_user_id: accounts['reviewer.id'], annotator_ids: [accounts['annotator_a.id'], accounts['annotator_b.id']],
  }, 201, crypto.randomUUID())
  await manager.write('/work-items/' + work.work_item_id + '/start', undefined, 200, crypto.randomUUID())
}

async function preview(page) {
  await click(page, '初切建议')
  await see(page, '待核对 · 3')
  assert.equal(await original(page).textContent(), sample.text)
  await page.getByText('建议 2 · [25, 44)', { exact: true }).click()
  assert.equal(await original(page).locator('.selected-segment').textContent(), sample.spans[1].text)
  await original(page).locator('span').last().click()
  assert.match(await page.locator('.suggestion-row [aria-pressed=true]').innerText(), /建议 3/)
  await click(page, '仅句号')
  await see(page, '待核对 · 2')
  await click(page, '取消预览')
  await see(page, '我的区间 · 0')
  await click(page, '初切建议')
  await click(page, '取消全选')
  assert.equal(await button(page, '采用 0 条建议').isDisabled(), true)
  await page.getByLabel('选用建议 1').check()
  const verified = page.waitForResponse(r => /\/assignments\/[0-9a-f-]+$/.test(r.url()))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await verified
  await click(page, '采用 1 条建议')
  const [first] = await ids(page)
  await click(page, '初切建议')
  await see(page, '待核对 · 2')
  if (process.env.M1_LAYOUT) await page.screenshot({ path: '../../.local/t03-preview.png', fullPage: true })
  await click(page, '采用 2 条建议')
  await see(page, '我的区间 · 3')
  assert.equal((await ids(page))[0], first)
  await click(page, '撤销初切')
  assert.deepEqual(await ids(page), [first])
  await click(page, '初切建议')
  await click(page, '采用 2 条建议')
}

async function resize(page, initial) {
  await page.getByText('区间 1 · [5, 24)', { exact: true }).click()
  await click(page, '修改边界')
  const end = page.getByLabel('终点（不含）')
  assert.ok(await button(page, '确认修改边界').isDisabled())
  await end.fill('11')
  await see(page, '边界切断了一个字符，请选中完整的字或表情。')
  assert.ok(await button(page, '确认修改边界').isDisabled())
  await end.fill('26')
  await see(page, '终点不能越过下一区间的起点。')
  await original(page).locator('mark span').first().evaluate(element => {
    const range = document.createRange()
    range.setStart(element.firstChild, 0)
    range.setEnd(element.firstChild, 18)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(range)
  })
  await page.waitForFunction(() => document.querySelectorAll('.revision input')[1].value === '23', null, { polling: 20 })
  await click(page, '确认修改边界')
  await see(page, '区间 1 · [5, 23)')
  assert.deepEqual(await ids(page), initial)
  await click(page, '与下段合并')
  await see(page, '两段之间有未划框的文字，请先调整边界。')
  assert.ok(await button(page, '确认合并').isDisabled())
  await click(page, '取消')
  await click(page, '撤销修改边界')
  await see(page, '区间 1 · [5, 24)')
}

async function splitAndMerge(page, initial) {
  await page.getByText('区间 2 · [25, 44)', { exact: true }).click()
  await click(page, '拆分')
  assert.equal(await page.locator('.comma-hints button').count(), 1)
  await page.getByLabel('拆分位置').fill('34')
  await see(page, '拆分点紧跟过渡语，指南建议将过渡语与后文放在一起。')
  await click(page, '逗号后 · 39')
  await see(page, '后段 [39, 44)')
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.ok(await page.locator('.split-preview .selection-preview').evaluateAll(parts =>
    parts.length === 2 && parts.every(part => part.scrollHeight <= part.clientHeight)))
  if (process.env.M1_LAYOUT) await page.screenshot({ path: '../../.local/t03-split.png', fullPage: true })
  await click(page, '确认拆分')
  await see(page, '区间 3 · [39, 44)')
  const split = await ids(page)
  assert.deepEqual([split[0], split[1], split[3]], initial)
  assert.equal(new Set(split).size, 4)
  await click(page, '与下段合并')
  await click(page, '确认合并')
  assert.deepEqual(await ids(page), initial)
  await click(page, '撤销合并')
  assert.deepEqual(await ids(page), split)
  assert.equal(await original(page).textContent(), sample.text)
  return split
}

export async function checkSegmentEdits(base, accounts, { a, manager }) {
  await createTask(client(base, accounts.project, manager), accounts)
  await a.setViewportSize({ width: 1280, height: 860 })
  await a.clock.pauseAt(new Date(await a.evaluate(() => Date.now()) + 10000))
  await click(a, '刷新列表')
  await click(a, '领取任务')
  const loaded = a.waitForResponse(r => r.url().endsWith('/draft'))
  await click(a, '开始切分')
  const url = (await loaded).url()
  const writes = []
  a.on('request', r => { if (r.url() === url && r.method() !== 'GET') writes.push(r.method()) })
  await preview(a)
  assert.deepEqual(writes, [])
  await a.clock.runFor(800)
  await saved(a, 1)
  const initial = await ids(a)
  const response = await a.request.get(url)
  const { graph, layout } = await response.json()
  const slices = graph.spans.map(({ start, end }) => ({ start, end, text: sample.text.slice(start, end) }))
  assert.deepEqual(slices, sample.spans)
  assert.deepEqual(graph.spans.map(item => item.id), initial)

  // 用同一份冻结正文直接请求一次非法切分，服务端独立拒绝切断代理对。
  const path = new URL(url).pathname.split('/projects/' + accounts.project)[1]
  graph.spans[0].end = 11
  const invalid = await client(base, accounts.project, a).draft(path, 'PATCH',
    { 'If-Match': response.headers().etag }, { graph, layout })
  assert.equal(invalid.status, 422)
  assert.match(invalid.body.message, /切断/)
  await resize(a, initial)
  const split = await splitAndMerge(a, initial)
  await a.clock.runFor(800)
  await saved(a, 2)
  assert.deepEqual(writes, ['POST', 'PATCH'])
  await a.reload()
  await openEditor(a)
  await saved(a, 2)
  assert.deepEqual(await ids(a), split)
  await see(a, '区间 2 · [25, 39)')
  await see(a, '区间 3 · [39, 44)')
  console.log('通过：T03 真实冻结、初切对照与勾选、调整边界、拆分合并、撤销、代理对双端拒绝和自动保存重开')
}
