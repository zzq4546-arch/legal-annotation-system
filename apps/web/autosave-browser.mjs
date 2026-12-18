// 接续手动保存演练。甲停在删空的第 3 版，乙还没有草稿。仅使用 verify.ps1 的独立库。
import assert from 'node:assert/strict'
import { button, click, see, saved, openEditor } from './draft-browser.mjs'

const offline = '离线 · 修改仅保留在本页'
const unknown = '连接中断 · 保存结果待核对'
const status = page => page.locator('.draft-bar strong').innerText()
const draft = '**/draft'

async function add(page, start, end) {
  await page.getByLabel('起点').fill(String(start))
  await page.getByLabel('终点（不含）').fill(String(end))
  await click(page, '添加区间')
}

function trace(page) {
  const methods = []
  page.on('request', request => {
    if (request.url().endsWith('/draft')) methods.push(request.method())
  })
  return methods
}

// 将一个请求交给测试决定何时放行。fetch 真正写库，fulfill 或 abort 决定浏览器能否收到回执。
async function intercept(page, path = draft) {
  const pending = Promise.withResolvers()
  await page.route(path, route => { pending.resolve(route) }, { times: 1 })
  return async method => {
    const timer = setTimeout(() => pending.reject(Error('未收到 ' + method + ' ' + path)), 7000)
    const route = await pending.promise.finally(() => clearTimeout(timer))
    assert.equal(route.request().method(), method)
    return route
  }
}

async function checkBatches(page) {
  const methods = trace(page)
  const first = await intercept(page)
  await add(page, 5, 10)
  await page.clock.runFor(600)
  await add(page, 10, 18)
  await page.clock.runFor(799)
  assert.deepEqual(methods, [])
  await page.clock.runFor(1)
  const post = await first('POST')
  const result = await post.fetch()
  assert.equal(result.status(), 201)
  assert.equal((await result.json()).graph.spans.length, 2)

  await see(page, '正在保存…')
  assert.ok(await button(page, '保存中…').isDisabled())
  // 收到第一份回执到发出第二笔之间，状态条也不能短暂宣称已保存。
  await page.locator('.draft-bar').evaluate(bar => {
    window.saveStates = []
    const read = () => bar.querySelector('.save-state strong')?.textContent
    window.saveWatcher = new MutationObserver(() => {
      const value = read()
      if (value && value !== window.saveStates.at(-1)) window.saveStates.push(value)
    })
    window.saveWatcher.observe(bar, { childList: true, characterData: true, subtree: true })
  })
  await click(page, '删除区间 2')
  await click(page, '删除区间 1')
  await page.clock.runFor(1200)
  assert.deepEqual(methods, ['POST'])
  assert.equal(await status(page), '正在保存…')

  // 旧响应返回时，待保存内容已改回空数组。下一次写必须继承真正的首存版本。
  const second = await intercept(page)
  await page.clock.resume()
  await post.fulfill({ response: result })
  const patch = await second('PATCH')
  assert.equal(patch.request().headers()['if-match'], result.headers().etag)
  assert.deepEqual(patch.request().postDataJSON().graph.spans, [])
  assert.equal(await status(page), '正在保存…')
  await see(page, '我的区间 · 0')
  await patch.continue()
  await saved(page, 2)
  const states = await page.evaluate(() => {
    window.saveWatcher.disconnect()
    const log = window.saveStates
    delete window.saveWatcher
    delete window.saveStates
    return log
  })
  assert.deepEqual(states.filter(value => value.startsWith('已保存')), ['已保存 · 第 2 版'])
  assert.deepEqual(methods, ['POST', 'PATCH'])
  console.log('通过：800 ms 合并、保存中继续删除、单个在途请求、旧回执不覆盖删空、下一批使用新 ETag')
}

async function checkLostReply(page) {
  const methods = trace(page)
  const held = await intercept(page)
  await add(page, 5, 10)
  const write = await held('PATCH')
  const result = await write.fetch()
  assert.equal((await result.json()).revision, 3)
  await add(page, 10, 18)
  await write.abort()
  await see(page, unknown)
  await saved(page, 4)
  assert.deepEqual(methods, ['PATCH', 'GET', 'PATCH'])
  const current = await (await page.request.get(write.request().url())).json()
  assert.equal(current.revision, 4)
  assert.deepEqual(current.graph.spans.map(s => [s.start, s.end]), [[5, 10], [10, 18]])
  console.log('通过：服务端已保存但浏览器丢失响应，读回确认第 3 版，只补存后续修改')
}

async function checkReconnect(page) {
  const methods = trace(page)
  await page.context().setOffline(true)
  await see(page, offline)
  await see(page, '浏览器已离线，联网后将重新检查')
  await add(page, 5, 10)
  await page.clock.runFor(1000)
  assert.deepEqual(methods, [])
  page.once('dialog', dialog => dialog.dismiss())
  await click(page, '返回任务')
  await see(page, '我的区间 · 1')
  // 切回窗口时暂时无法复查权限，联网后要自动恢复同一份内存草稿。
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await button(page, '重新核验任务').waitFor()
  await page.clock.resume()
  await page.context().setOffline(false)
  await saved(page, 4)
  await page.locator('.health').waitFor({state:'detached'})
  await see(page, '区间 1 · [5, 10)')
  assert.deepEqual(methods, ['GET', 'PATCH'])
  console.log('通过：离线编辑、离开保护、焦点复核中断、联网自动验权和读回后补存')
}

async function checkInterruptedWrite(page) {
  const methods = trace(page)
  const held = await intercept(page)
  await click(page, '删除区间 2')
  await click(page, '保存草稿')
  const lost = await held('PATCH')
  const failedCheck = await intercept(page)
  await lost.abort()
  await see(page, unknown)
  const read = await failedCheck('GET')
  await read.fulfill({ status: 503, json: { message: '暂时不可用' } })
  await see(page, unknown)
  await saved(page, 5)
  assert.deepEqual(methods, ['PATCH', 'GET', 'GET', 'PATCH'])
  const current = await (await page.request.get(lost.request().url())).json()
  assert.equal(current.revision, 5)
  assert.equal(current.graph.spans.length, 1)
  console.log('通过：写入未到达、首次核对 503，退避后重新核对并补存')
}

async function checkCompetingEdit(page) {
  const peer = await page.context().newPage()
  peer.setDefaultTimeout(7000)
  await peer.goto(page.url())
  await openEditor(peer)
  await saved(peer, 4)
  // 此处专测手动核对。暂停同一浏览器上下文的定时器，避免自动重试先占用拦截的 GET。
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 10000))
  const methods = trace(page)
  await page.route(draft, route => route.abort(), { times: 1 })
  await click(page, '删除区间 1')
  await click(page, '保存草稿')
  await see(page, unknown)
  const read = await intercept(page)
  await click(page, '立即核对')
  const pending = await read('GET')
  await add(peer, 10, 18)
  await click(peer, '保存草稿')
  await saved(peer, 5)
  await pending.continue()
  await see(page, '服务器最新 · 第 5 版')
  await see(page, '我的区间 · 0')
  assert.equal(await button(page, '查看冲突').count(), 1)
  assert.equal(await button(page, '保存草稿').count(), 0)
  assert.deepEqual(methods, ['PATCH', 'GET'])
  page.once('dialog', dialog => dialog.accept())
  await click(page, '采用最新版')
  await saved(page, 5)
  await see(page, '我的区间 · 2')
  await peer.close()
  console.log('通过：手动立即核对，另一页抢先保存时暂停写入并保留本页空稿')
}

async function checkRejectedEdit(page) {
  const methods = trace(page)
  await page.route(draft, route => route.fulfill({
    status: 422, json: { code: 'INVALID_BUSINESS_DATA', message: '模拟区间校验失败' },
  }), { times: 1 })
  await click(page, '删除区间 2')
  await page.clock.runFor(800)
  await see(page, '模拟区间校验失败')
  await page.clock.runFor(32000)
  assert.deepEqual(methods, ['PATCH'])
  await click(page, '撤销删除')
  await saved(page, 5)
  console.log('通过：模拟 422 时保留区间且不自动重放，撤销到已存内容无需写入')
}

async function checkLeave(page) {
  const methods = trace(page)
  const token = await intercept(page, '**/auth/csrf')
  await click(page, '删除区间 1')
  await click(page, '保存草稿')
  const held = await token('GET')
  const response = await held.fetch()
  const cancelled = page.waitForEvent('requestfailed', request => request.url().endsWith('/auth/csrf'))
  page.once('dialog', dialog => dialog.accept())
  await click(page, '返回任务')
  await cancelled
  await held.fulfill({ response })
  await page.clock.runFor(3000)
  assert.deepEqual(methods, [])
  await click(page, '开始切分')
  await saved(page, 5)
  await see(page, '我的区间 · 2')
  console.log('通过：获取令牌期间确认离开，取消待发写入，重开仍为第 5 版')
}

async function checkNewAttempt(page) {
  const methods = trace(page)
  await click(page, '删除区间 1')
  // M2-07 暂未开放退回操作。用实际分派响应模拟切回窗口时发现新尝试。
  await page.route(/\/assignments\/[0-9a-f-]+$/, async route => {
    const result = await route.fetch()
    const json = await result.json()
    json.my_progress.progress_id = crypto.randomUUID()
    json.my_progress.attempt++
    await route.fulfill({ response: result, json })
  }, { times: 1 })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await see(page, '尝试已更新 · 本页只读')
  await see(page, '区间 1 · [10, 18)')
  assert.ok(await button(page, '删除区间 1').isDisabled())
  await page.clock.runFor(4000)
  assert.deepEqual(methods, [])
  page.once('dialog', dialog => dialog.accept())
  await click(page, '返回任务')
  await click(page, '继续标注')
  await click(page, '开始切分')
  await saved(page, 5)
  await see(page, '我的区间 · 2')
  await page.clock.resume()
  console.log('通过：模拟尝试变更后保留本页只读副本，不向新尝试发送旧编辑')
}

export async function checkAutosave({ a, b }) {
  await checkBatches(b)
  await checkLostReply(b)
  await checkReconnect(a)
  await checkInterruptedWrite(b)
  await checkCompetingEdit(a)
  await checkRejectedEdit(a)
  await checkLeave(a)
  await checkNewAttempt(a)
  await b.context().setOffline(true)
  await see(b, offline)
  await click(b, '删除区间 1')
  if (process.env.M1_LAYOUT) await b.screenshot({ path: '../../.local/offline.png', fullPage: true })
}

export async function checkPausedRecovery(page) {
  const methods = trace(page)
  await page.context().setOffline(false)
  await see(page, '分派或人员资格不完整，任务已暂停。')
  assert.equal(await page.locator('.segment-list').count(), 0)
  assert.deepEqual(methods, ['GET'])
  console.log('通过：离线期间轮次暂停，恢复时只读回核验，不能继续补写')
}
