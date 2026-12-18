// 仅在 verify.ps1 创建的独立试验库执行。所有数据均为合成示例。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkManualDrafts } from './draft-browser.mjs'
import { checkAutosave, checkPausedRecovery } from './autosave-browser.mjs'
import { checkSegmentation } from './segmentation.mjs'
import { checkSegmentEdits } from './segmentation-edits.mjs'
import { checkSubmissions, checkMetrics, checkReview, checkLabels, checkRelations, checkDiagram } from './phase-workflow.mjs'
import { checkBatch } from './batch-browser.mjs'
import { checkImports } from './import-browser.mjs'
import { checkClasses } from './class-browser.mjs'
import { checkFullRound } from './full-round.mjs'
import { checkProtocol } from './workflow-api.mjs'
import { checkM6Ui } from './m6-browser.mjs'
import { checkM606Ui } from './m6-06-browser.mjs'
import { chromium } from 'playwright-core'

const base = process.env.LOCAL_WEB_URL
assert.match(base ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(process.env.M1_TEST_DB, 'isolated')
const accounts = Object.fromEntries(readFileSync('../../.local/accounts.properties', 'utf8')
  .split(/\r?\n/).filter(line => line.includes('=')).map(line => line.split('=')))

const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()
const see = (page, text) => page.getByText(text, { exact: true }).first().waitFor()

async function signIn(browser, login) {
  // 每个账号隔离一个会话，允许同一账号再打开第二个标签页核对修订冲突。
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(7000)
  page.on('pageerror', error => console.log('页面错误', error.message))
  // 先在 800 ms 窗口内验证划框与手动保存，自动保存用例再推进时钟。
  if (login.startsWith('annotator_')) {
    await page.clock.install({ time: new Date('2026-12-13T00:00:00Z') })
    await page.clock.pauseAt(new Date('2026-12-13T00:01:00Z'))
  }
  await page.goto(base)
  await page.getByLabel('账号').fill(login)
  await page.getByLabel('密码').fill(accounts[login])
  await click(page, '登录')
  await see(page, login)
  if (login !== 'outsider') await click(page.getByRole('article').filter({ hasText: '法律论证试点项目' }), '进入项目')
  return page
}

async function createFirst(manager) {
  await click(manager, '粘贴正文')
  await manager.getByLabel('文书正文').fill('前言🙂\n本院认为，原告已履行义务。\n判决如下')
  await manager.getByLabel('文书标题').fill('合成文书')
  await manager.getByLabel('案号').fill('示例 01')
  await click(manager, '预览正文')
  await manager.getByLabel('预览原文').evaluate(area => area.setSelectionRange(5, 18))
  await click(manager, '使用此范围')
  await see(manager, '合成文书 · [5, 18)')
  // 故意丢弃已写入数据库的首次响应，页面应复用原键重试。
  await manager.route('**/documents', async route => {
    const response = await route.fetch()
    assert.equal(response.status(), 201)
    await route.abort()
  }, { times: 1 })
  await click(manager, '确认并冻结')
  await click(manager, '用原请求确认冻结结果')
  await see(manager, '正文与范围已冻结')
  await see(manager, '示例 01')
  if (process.env.M1_LAYOUT) await manager.screenshot({ path: '../../.local/import.png', fullPage: true })
  await manager.reload()
  // M6-09B：地址路由保留当前项目；刷新后仍在同一项目工作空间，不再点击首页的“进入项目”。
  await manager.getByRole('button', { name: '切换工作空间' }).waitFor()
  await click(manager, '查看与分派')
  await see(manager, '示例 01')
  await manager.getByLabel('任务名称').fill('第一轮试验')
  await manager.getByLabel('标注员甲').selectOption({ label: 'annotator_a' })
  await manager.getByLabel('标注员乙').selectOption({ label: 'annotator_b' })
  await manager.getByLabel('主裁').selectOption({ label: 'reviewer' })
  await click(manager, '创建分派')
  await see(manager, '指南已确认 0 / 2')
  assert.equal(await button(manager, '启动切分').isDisabled(), true)
}

async function acknowledge(page) {
  await click(page, '阅读指南')
  await click(page, '确认已阅读')
  await page.getByText(/已确认阅读 ·/).waitFor()
  await click(page, '我的任务')
  await see(page, '待项目负责人启动切分')
}

async function checkBrowser(browser) {
  const manager = await signIn(browser, 'manager')
  await createFirst(manager)
  const a = await signIn(browser, 'annotator_a')
  const b = await signIn(browser, 'annotator_b')
  await acknowledge(a)
  await click(manager, '刷新轮次')
  await see(manager, '指南已确认 1 / 2')
  assert.equal(await button(manager, '启动切分').isDisabled(), true)
  await acknowledge(b)
  await click(manager, '刷新轮次')
  await see(manager, '指南已确认 2 / 2')
  await click(manager, '启动切分')
  await see(manager, '独立切分')
  await Promise.all([a, b].map(async page => {
    await click(page, '刷新列表')
    await click(page, '领取任务')
    await see(page, '独立切分 · v1.2 · 已领取')
    assert.equal(await page.locator('mark').textContent(), '本院认为，原告已履行义务。')
  }))
  const reviewer = await signIn(browser, 'reviewer')
  await see(reviewer, '我主裁的轮次')
  await see(reviewer, '第一轮试验')
  const outsider = await signIn(browser, 'outsider')
  await see(outsider, '暂无可访问的项目。')
  console.log('通过：五个独立账号，粘贴预览、选区冻结、分派、双人阅读、启动、并发领取和主裁范围')
  return { manager, a, b, reviewer, outsider }
}

async function checkManagement({ manager, a }) {
  // 成员列表未返回时就填写账号，加载完毕后表单输入也必须保留。
  const release = Promise.withResolvers()
  await manager.route('**/members?limit=100', async route => {
    await release.promise
    await route.continue()
  }, { times: 1 })
  await click(manager, '成员权限')
  await manager.getByLabel('账号', { exact: true }).fill('outsider')
  await manager.getByLabel('标注', { exact: true }).check()
  release.resolve()
  await see(manager, 'annotator_a')
  assert.equal(await manager.getByLabel('账号', { exact: true }).inputValue(), 'outsider')
  await click(manager, '保存权限')
  await see(manager, 'outsider 的权限已保存。')
  await manager.locator('.row').filter({ hasText: 'outsider' }).getByRole('button').click()
  manager.once('dialog', dialog => dialog.accept())
  await click(manager, '撤销权限')
  await see(manager, 'outsider 的权限已撤销。')

  await click(manager, '标注指南')
  await click(manager, '发布新版本')
  await manager.getByLabel('版本号').fill('界面测试版')
  await manager.getByLabel('指南正文').fill('本轮仅作合成数据验证。')
  await click(manager, '确认发布')
  await see(manager, '标注指南 · 界面测试版')

  await click(manager, '文书导入')
  await manager.locator('input[type=file]').setInputFiles({
    name: '新文书.txt', mimeType: 'text/plain', buffer: Buffer.from('甲𠮷乙'),
  })
  await click(manager, '预览正文')
  await see(manager, '新文书 · [0, 4)')
  await click(manager, '取消预览')
  assert.equal(await manager.getByLabel('预览原文').count(), 0)
  await manager.setViewportSize({ width: 390, height: 844 })
  if (process.env.M1_LAYOUT) await manager.screenshot({ path: '../../.local/mobile.png', fullPage: true })
  assert.ok(await manager.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await manager.setViewportSize({ width: 1380, height: 880 })

  await click(manager, '任务轮次')
  await manager.locator('.choice').filter({ hasText: '第一轮试验' }).click()
  await manager.locator('.row').filter({ hasText: 'annotator_a' }).getByRole('button').click()
  await manager.getByLabel('撤销 annotator_a 的原因').fill('联调结束')
  await click(manager, '确认撤销')
  await see(manager, '已撤销')
  await a.evaluate(() => window.dispatchEvent(new Event('focus')))
  await see(a, '你目前没有任务。')
  assert.equal(await a.locator('mark').count(), 0)
  assert.equal(await a.locator('.segment-list').count(), 0)
  console.log('通过：丢失冻结响应后重试、刷新回看、成员授权与撤权、发布、文件取消、窄屏及撤销后清屏')
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const pages = await checkBrowser(browser)
  await checkSegmentation(pages)
  await checkProtocol(base, accounts, pages)
  await checkImports(base, accounts, await signIn(browser,'manager'), pages.a)
  await checkManualDrafts(pages)
  await checkAutosave(pages)
  await checkManagement(pages)
  await checkPausedRecovery(pages.b)
  await checkSegmentEdits(base, accounts, pages)
  await checkSubmissions(base, accounts, pages)
  const metrics = await checkMetrics(base, accounts, pages)
  await checkReview(metrics, pages)
  const labels = await checkLabels(metrics, pages, accounts)
  await checkRelations(metrics.users, labels, pages)
  const finalReview = await checkDiagram(metrics.users, accounts, pages)
  await checkBatch(base, accounts, await signIn(browser,'manager'), pages.a)
  const device = await signIn(browser, 'annotator_a')
  await checkFullRound({ base, accounts, pages, device, users: metrics.users, finalReview, labels, metrics })
  await checkClasses({ base, accounts, manager: pages.manager, signIn: login => signIn(browser, login) })
  await checkM6Ui(browser, base, accounts)
  await checkM606Ui(browser, base, accounts)
} catch (error) {
  for (const context of browser.contexts()) {
    for (const page of context.pages()) console.log((await page.locator('body').innerText()).slice(-450))
  }
  throw error
} finally {
  await browser.close()
}
