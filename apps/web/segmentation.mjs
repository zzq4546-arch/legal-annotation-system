// 复用五账号演练的两个独立会话，原文前言包含一个占两个 UTF-16 位置的表情。
import assert from 'node:assert/strict'

const text = '前言🙂\n本院认为，原告已履行义务。\n判决如下'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()
const see = (page, value) => page.getByText(value, { exact: true }).first().waitFor()
const original = page => page.getByRole('region', { name: '文书原文' })

async function dragLastPart(page) {
  const rect = await original(page).locator('mark').evaluate(mark => {
    const range = document.createRange()
    range.setStart(mark.firstChild, 5)
    range.setEnd(mark.firstChild, 13)
    const { left, right, top, height } = range.getBoundingClientRect()
    return { left, right, y: top + height / 2 }
  })
  await page.mouse.move(rect.right - 1, rect.y)
  await page.mouse.down()
  await page.mouse.move(rect.left + 1, rect.y, { steps: 8 })
  await page.mouse.up()
  await see(page, '原告已履行义务。')
  assert.equal(await page.getByLabel('起点').inputValue(), '10')
  assert.equal(await page.getByLabel('终点（不含）').inputValue(), '18')
}

async function checkSelection(page) {
  await dragLastPart(page)
  await click(page, '添加区间')
  await see(page, '区间 1 · [10, 18)')
  // 一次选择跨越没有切分的文字与已着色节点，坐标仍须按整篇原文计算。
  await original(page).locator('mark').evaluate(mark => {
    const range = document.createRange()
    range.selectNodeContents(mark)
    window.getSelection().removeAllRanges()
    window.getSelection().addRange(range)
  })
  await see(page, '与区间 1 重叠，请重新选择。')
  assert.equal(await button(page, '添加区间').isDisabled(), true)
  await page.getByLabel('起点').fill('0')
  await see(page, '只能在高亮的说理范围内划框。')
  await page.getByLabel('起点').fill('5')
  await page.getByLabel('终点（不含）').fill('10')
  await click(page, '添加区间')
  await see(page, '区间 1 · [5, 10)')
  await see(page, '区间 2 · [10, 18)')
  await page.getByText('区间 2 · [10, 18)').click()
  assert.equal(await original(page).locator('.selected-segment').textContent(), '原告已履行义务。')
  assert.equal(await original(page).textContent(), text)
  await original(page).getByText('本院认为，', { exact: true }).click()
  assert.match(await page.locator('.segment-row [aria-pressed=true]').innerText(), /区间 1/)
  await click(page, '删除区间 1')
  await see(page, '区间 1 · [10, 18)')
  await click(page, '撤销删除')
  await see(page, '我的区间 · 2')
}

async function checkRecheck(page) {
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event('focus')))
  const detail = /\/assignments\/[0-9a-f-]+$/
  await page.route(detail, route => route.abort(), { times: 1 })
  await focus()
  await button(page, '重新核验任务').waitFor()
  assert.equal(await original(page).count(), 0)
  await click(page, '重新核验任务')
  await see(page, '我的区间 · 2')

  // 先发的请求最后才失败。旧响应不能盖掉第二次核验的结果。
  const pending = Promise.withResolvers()
  await page.route(detail, route => { pending.resolve(route) }, { times: 1 })
  await focus()
  const first = await pending.promise
  await focus()
  await see(page, '我的区间 · 2')
  await first.fulfill({ status: 404, json: { message: '旧响应' } })
  await page.clock.runFor(20)
  await see(page, '区间 2 · [10, 18)')
}

export async function checkSegmentation({ a, b }) {
  const writes = []
  a.on('request', request => {
    if (request.method() !== 'GET') writes.push(request.method())
  })
  for (const page of [a, b]) {
    await click(page, '开始切分')
    await see(page, '我的区间 · 0')
    assert.equal(await original(page).textContent(), text)
    assert.equal(await button(page, '添加区间').isDisabled(), true)
  }
  await checkSelection(a)
  await see(b, '我的区间 · 0')
  await checkRecheck(a)
  if (process.env.M1_LAYOUT) await a.screenshot({ path: '../../.local/segments.png', fullPage: true })
  await a.setViewportSize({ width: 390, height: 844 })
  if (process.env.M1_LAYOUT) await a.screenshot({ path: '../../.local/segments-mobile.png', fullPage: true })
  assert.ok(await a.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  for (const action of ['标注指南', '返回项目', '退出登录']) {
    await a.getByRole('button', { name: '打开导航' }).click()
    a.once('dialog', dialog => dialog.dismiss())
    await click(a, action)
    await see(a, '我的区间 · 2')
  }
  a.once('dialog', dialog => dialog.dismiss())
  await click(a, '返回任务')
  await see(a, '我的区间 · 2')
  assert.deepEqual(writes, [])
  await b.getByLabel('起点').fill('5')
  await b.getByLabel('终点（不含）').fill('18')
  await click(b, '添加区间')
  await see(b, '我的区间 · 1')
  await b.clock.runFor(799)
  b.once('dialog', dialog => dialog.accept())
  await click(b, '返回任务')
  await b.clock.runFor(1000)
  await click(b, '开始切分')
  await see(b, '我的区间 · 0')
  console.log('通过：原文拖选、跨节点、边界反馈、排序与定位、删除恢复、双人隔离、断网复查、切页保护与窄屏')
}
