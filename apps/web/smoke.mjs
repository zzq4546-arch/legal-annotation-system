import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'

const base = process.env.LOCAL_WEB_URL ?? 'http://127.0.0.1:5173'
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) throw Error('仅允许测试本机页面')
const accounts = Object.fromEntries(readFileSync('../../.local/accounts.properties', 'utf8')
  .split(/\r?\n/).filter(line => line.includes('=')).map(line => line.split('=')))

async function signIn(page, login) {
  await page.getByLabel('账号').fill(login)
  await page.getByLabel('密码').fill(accounts[login])
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('heading', { name: login, exact: true }).waitFor()
}

async function checkOverlappingRefresh(page) {
  // 先挂起第一次查询，再让第二次查询收到 401。过期的成功响应不能恢复登录。
  // 只延迟浏览器接收第一份真实响应的时间，避免两个拦截器争抢同一条请求。
  await page.evaluate(() => {
    const original = window.fetch
    const held = Promise.withResolvers()
    const ready = Promise.withResolvers()
    let first = true
    window.fetch = async (...args) => {
      if (args[0] !== '/api/v1/me') return original(...args)
      if (!first) return new Response(null, { status: 401 })
      first = false
      const response = await original(...args)
      ready.resolve(response.status)
      await held.promise
      return response
    }
    window.testRefresh = { ready: ready.promise, release: held.resolve, original }
    window.dispatchEvent(new Event('focus'))
  })
  await page.waitForFunction(() => window.testRefresh.ready.then(status => status === 200), null, { timeout: 5000 })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await page.getByText('登录已失效，请重新登录。').waitFor()
  await page.evaluate(async () => {
    window.fetch = window.testRefresh.original
    window.testRefresh.release()
    delete window.testRefresh
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  assert.equal(await page.getByRole('button', { name: '登录', exact: true }).count(), 1)
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage()
  const path = '/actuator/health/readiness'
  const response = page.waitForResponse(base + path)
  await page.goto(base)
  assert.equal((await (await response).json()).status, 'UP')
  await page.locator('.health').waitFor({state:'detached'})

  // 仅在第二次请求模拟服务不可用，重试必须重新访问真实后端。
  await page.route('**' + path, route => route.fulfill({ status: 503 }), { times: 1 })
  const retry = page.getByRole('button', { name: '重新检查' })
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await page.getByText(/连接失败/).waitFor()
  const recovered = page.waitForResponse(base + path)
  await retry.click()
  assert.equal((await recovered).status(),200)
  await page.locator('.health').waitFor({state:'detached'})
  console.log('通过：浏览器访问真实健康检查、模拟 503、重试恢复')

  await page.getByLabel('账号').fill('annotator_a')
  await page.getByLabel('密码').fill('wrong')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByText(/账号或密码错误/).waitFor()
  const other = await browser.newPage()
  await other.goto(base)
  await signIn(page, 'annotator_a')
  await signIn(other, 'annotator_b')
  await page.reload()
  await page.getByRole('heading', { name: 'annotator_a' }).waitFor()
  await page.getByRole('button', { name: '进入项目' }).first().click()
  await page.getByRole('button', { name: '我的任务' }).waitFor()
  const logout = page.waitForResponse(base + '/api/v1/auth/logout')
  await page.getByRole('button', { name: '退出登录', exact: true }).click()
  assert.equal((await logout).status(), 204)
  await page.getByRole('button', { name: '登录', exact: true }).waitFor()
  assert.equal((await page.request.get(base + '/api/v1/me')).status(), 401)
  await other.reload()
  await other.getByRole('heading', { name: 'annotator_b' }).waitFor()
  await signIn(page, 'outsider')
  await page.getByText('暂无可访问的项目。').waitFor()
  console.log('通过：错密提示、双人独立会话、刷新、退出隔离和无项目账号')
  await checkOverlappingRefresh(page)
  console.log('通过：模拟会话失效后，迟到的个人资料不会覆盖新状态')
} finally {
  await browser.close()
}
