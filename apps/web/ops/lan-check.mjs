// 只操作 lab 的一次性合成库。两个浏览器进程共享同一 HTTPS 服务。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { X509Certificate, createHash } from 'node:crypto'
import { chromium } from 'playwright-core'
import { lab } from './lab.mjs'
import { base, service, prepare } from './service.mjs'
import { probe } from './lan.mjs'

async function signIn(browser, login, password, width) {
  const page = await browser.newPage({ viewport: { width, height: 850 } })
  page.setDefaultTimeout(12000)
  await page.goto(base)
  await page.getByLabel('账号').fill(login)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByText('工作概览').waitFor()
  const cookie = (await page.context().cookies()).find(c => c.name === '__Host-LAS')
  assert(cookie?.secure && cookie.httpOnly && cookie.path === '/')
  assert(await page.evaluate(() => isSecureContext && document.documentElement.scrollWidth <= innerWidth + 1))
  return page
}

// 从真实页面发请求，共用浏览器的临时证书信任和会话。
async function identity(page, login) {
  const result = await page.evaluate(async () => {
    const res = await fetch('/api/v1/me', { cache: 'no-store' })
    return [res.status, res.ok ? (await res.json()).login : null]
  })
  assert.deepEqual(result, login ? [200, login] : [401, null])
}

await lab(async ctx => {
  await service(ctx, ctx.port, async () => {
    await prepare(ctx.db, ctx.accounts)
    const ca = readFileSync(join(ctx.dir, 'tls-' + ctx.port + '.pem'))
    const target = { host: '127.0.0.1', port: 18495 }
    await probe(target, ca)
    await assert.rejects(probe(target, []), /self.signed|certificate/i)
    console.log('PASS HTTPS 可信证书、错误信任链拒绝、健康和前端')
    // 只信任本次生成的临时测试公钥，禁止全局忽略 HTTPS 错误。
    const key = new X509Certificate(ca).publicKey.export({ type: 'spki', format: 'der' })
    const pin = createHash('sha256').update(key).digest('base64')
    const browsers = []
    try {
      for (let i = 0; i < 2; i++) browsers.push(await chromium.launch({
        channel: 'chrome', args: ['--ignore-certificate-errors-spki-list=' + pin]
      }))
      const [a,b] = await Promise.all(['annotator_a','annotator_b'].map((id,i) =>
        signIn(browsers[i], id, ctx.accounts[id], i ? 390 : 1366)))
      await Promise.all([identity(a,'annotator_a'), identity(b,'annotator_b')])
      await a.getByRole('button', { name: '退出登录' }).first().click()
      await a.getByLabel('账号').waitFor()
      await identity(a, null)
      await b.reload()
      await identity(b,'annotator_b')
      console.log('PASS 两个 Chrome 进程、两种宽度、独立账号、Cookie 与单端退出隔离')
    } finally { await Promise.all(browsers.map(browser => browser.close())) }
  })
})
