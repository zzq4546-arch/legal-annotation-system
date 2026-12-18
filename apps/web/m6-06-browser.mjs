import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { client } from './workflow-api.mjs'
import { newRound, attemptPath } from './phase-workflow.mjs'

const text = '本院认为，原告与被告签订的合同系双方真实意思表示，内容不违反法律、行政法规的强制性规定，应属合法有效。' +
  '当事人应当按照约定全面履行自己的义务。原告已依约提供劳务，并提交了欠条、转账记录等证据予以证明。' +
  '被告未按约支付全部报酬，其行为已构成违约，应当承担继续履行、支付报酬及相应利息的责任。' +
  '关于原告主张的其余款项，因其提交的证据不足以证明双方就此达成合意，本院不予支持。' +
  '综上，依照《中华人民共和国民法典》第五百零九条、第五百七十七条之规定，判决如下：被告于本判决生效之日起十日内向原告支付剩余劳务报酬。'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const see = (page, text) => page.getByText(text, { exact: true }).first().waitFor()

async function openActor(browser, base, accounts, login) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  await page.goto(base)
  await page.getByLabel('账号', { exact: true }).fill(login)
  await page.getByLabel('密码', { exact: true }).fill(accounts[login])
  await button(page, '登录').click()
  await page.getByRole('heading', { name: login, exact: true }).waitFor()
  return { context, page }
}

async function openTask(page, title, onList) {
  // M6-09B：刷新/直链后可能已经在项目工作空间，此时无需也不能再点击首页的“进入项目”。
  if (await button(page, '进入项目').count()) await button(page, '进入项目').first().click()
  await button(page, '我的任务').click()
  await button(page, '刷新列表').click()
  const row = page.locator('.row').filter({ hasText: title }).first()
  await row.waitFor()
  if (onList) await onList()
  await row.getByRole('button', { name: '继续标注', exact: true }).click()
  await button(page, '开始切分').click()
  await page.locator('.segmentation').waitFor()
}

async function targetState(page) {
  return page.evaluate(() => {
    const target = document.querySelector('.submission-end')
    const bar = document.querySelector('.bar, .mobile-bar, .topbar')
    const rect = target.getBoundingClientRect()
    const top = bar ? bar.getBoundingClientRect().bottom : 0
    return {
      top: rect.top, bottom: rect.bottom, viewTop: top, viewBottom: innerHeight,
      visible: rect.top >= top - 1 && rect.bottom <= innerHeight + 1,
      partial: rect.bottom > top && rect.top < innerHeight && (rect.top < top - 1 || rect.bottom > innerHeight + 1),
      located: target.getAttribute('data-located'), scrollY,
      focused: document.activeElement === target || target.contains(document.activeElement),
    }
  })
}

async function locateAndWait(page, full = true) {
  await button(page, '定位提交区').click()
  await waitLocated(page, full)
}

async function waitLocated(page, full = true) {
  await page.waitForFunction(() => document.querySelector('.submission-end')?.getAttribute('data-located') === 'true')
  if (full) await page.waitForFunction(() => {
    const t = document.querySelector('.submission-end').getBoundingClientRect()
    const b = document.querySelector('.bar, .mobile-bar, .topbar').getBoundingClientRect().bottom
    return t.top >= b - 1 && t.bottom <= innerHeight + 1
  })
}

// 已可见/部分可见场景下直接触发按钮事件，避免 Playwright 为点击顶部按钮先行滚动，污染“定位是否引起滚动”的断言。
async function locateProgrammatic(page, full = true) {
  await page.evaluate(() => document.querySelector('.to-submit').click())
  await waitLocated(page, full)
}

async function waitLocatedGone(page) {
  await page.waitForFunction(() => !document.querySelector('.submission-end')?.hasAttribute('data-located'))
}

async function checkLocate(page, screens) {
  await page.setViewportSize({ width: 1440, height: 720 })
  await page.evaluate(() => window.scrollTo(0, 0))
  assert.equal((await targetState(page)).visible, false)
  await locateAndWait(page)
  let state = await targetState(page)
  assert.equal(state.visible, true)
  assert.equal(state.focused, true)
  assert.equal(state.located, 'true')
  await screens?.('08-locate-feedback.png')
  await waitLocatedGone(page)

  // 已经完整可见时不再滚动，但必须出现强调并接收键盘焦点。
  await page.evaluate(() => {
    const t = document.querySelector('.submission-end')
    window.scrollTo(0, window.scrollY + t.getBoundingClientRect().top - 180)
  })
  const before = await targetState(page)
  assert.equal(before.visible, true)
  await locateProgrammatic(page, false)
  const after = await targetState(page)
  assert.equal(after.located, 'true')
  assert.ok(Math.abs(after.scrollY - before.scrollY) <= 1, '已可见时不应发生滚动')
  assert.equal(after.focused, true)
  await waitLocatedGone(page)

  // 部分可见时仍要滚动到完整可见，避免只露出顶部却没有任何反馈。
  await page.evaluate(() => {
    const t = document.querySelector('.submission-end')
    window.scrollTo(0, window.scrollY + t.getBoundingClientRect().top - innerHeight + 24)
  })
  const partial = await targetState(page)
  assert.equal(partial.partial, true)
  await locateProgrammatic(page)
  assert.equal((await targetState(page)).visible, true)
  await waitLocatedGone(page)

  // 连续点击不会丢失强调，第二次点击重新计时。
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.evaluate(() => { const b = document.querySelector('.to-submit'); b.click(); b.click() })
  await page.waitForTimeout(950)
  assert.equal((await targetState(page)).located, 'true')
  await page.waitForTimeout(280)
  assert.equal((await targetState(page)).located, null)

  // 键盘触发。
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.locator('.to-submit').focus()
  await page.keyboard.press('Enter')
  await page.waitForFunction(() => document.querySelector('.submission-end')?.getAttribute('data-located') === 'true')
  assert.equal((await targetState(page)).focused, true)
  await waitLocatedGone(page)

  // 减少动态效果：瞬间定位，不播放强调动画，仍保留静态轮廓。
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(() => window.scrollTo(0, 0))
  await locateAndWait(page)
  assert.equal((await targetState(page)).visible, true)
  assert.equal(await page.locator('.submission-end').evaluate(el => el.getAnimations().length), 0)
  await waitLocatedGone(page)
  await page.emulateMedia({ reducedMotion: 'no-preference' })

  // 内部滚动容器：不依赖 window 滚动。
  const internal = await page.evaluate(async () => {
    const { locateTarget } = await import('/src/locateTarget.ts')
    const box = document.createElement('div')
    box.style.cssText = 'position:fixed;left:0;top:0;width:280px;height:120px;overflow:auto;visibility:hidden'
    const inner = document.createElement('div')
    inner.style.height = '600px'
    const target = document.createElement('div')
    target.setAttribute('data-test-target', '')
    target.style.cssText = 'height:40px;margin-top:520px'
    inner.append(target)
    box.append(inner)
    document.body.append(box)
    locateTarget(target, '[data-test-target]')
    await new Promise(resolve => setTimeout(resolve, 500))
    const out = { scrollTop: box.scrollTop, located: target.getAttribute('data-located') }
    box.remove()
    return out
  })
  assert.ok(internal.scrollTop > 300, '内部容器未滚动: ' + internal.scrollTop)
  assert.equal(internal.located, 'true')

  // 侧栏收起和展开后仍能定位；收起状态保留独立品牌标识。
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => window.scrollTo(0, 0))
  await button(page, '收起侧栏').click()
  await page.locator('.rail[data-collapsed="true"]').waitFor()
  assert.equal(await page.locator('.rail .brand-compact .brand-mark').count(), 1)
  await screens?.('05-sidebar-collapsed.png')
  await locateAndWait(page)
  assert.equal((await targetState(page)).visible, true)
  await waitLocatedGone(page)
  await button(page, '展开侧栏').click()
  await page.locator('.rail[data-collapsed="false"]').waitFor()
}

async function checkSaveStates(page, api, task, screens) {
  const saved = page.locator('.save-state[data-tone="saved"]')
  await saved.waitFor()
  await see(page, '已保存 · 第 1 版')
  await see(page, '修改后会自动保存。')
  assert.equal(await button(page, '保存草稿').count(), 0)
  assert.equal(await page.locator('.save-check').count(), 1)

  // 右侧区间：元信息独立一行，正文占满卡片宽度，长文本可展开和收起。
  const layout = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.segment-row')]
    return rows.map(row => {
      const label = row.querySelector('.segment-label-line')
      const body = row.querySelector('.segment-body-text')
      const remove = row.querySelector('.segment-remove')
      return {
        labelWhiteSpace: getComputedStyle(label).whiteSpace,
        labelHeight: label.getBoundingClientRect().height,
        bodyWidth: body.getBoundingClientRect().width,
        cardWidth: row.getBoundingClientRect().width,
        removeHeight: remove.getBoundingClientRect().height,
        removeWidth: remove.getBoundingClientRect().width,
      }
    })
  })
  assert.equal(layout.length, 2)
  for (const row of layout) {
    assert.equal(row.labelWhiteSpace, 'nowrap')
    assert.ok(row.labelHeight < 28, '坐标行被迫换行: ' + row.labelHeight)
    assert.ok(row.bodyWidth > row.cardWidth - 32, '正文宽度不足: ' + row.bodyWidth + '/' + row.cardWidth)
    assert.ok(row.removeHeight >= 27 && row.removeWidth >= 40)
  }
  const clamped = page.locator('.segment-body-text .is-clamped')
  const clampedCount = await clamped.count()
  assert.ok(clampedCount >= 1)
  await button(page, '展开全文').first().click()
  assert.equal(await clamped.count(), clampedCount - 1)
  await button(page, '收起').first().click()
  assert.equal(await clamped.count(), clampedCount)
  await screens?.('09-interval-list.png', { element: true })

  // 修改后出现明确、可点击的保存按钮。
  await button(page, '删除区间 2').click()
  await see(page, '本页有未保存的修改')
  await see(page, '停止编辑后会自动保存，也可立即保存。')
  assert.equal(await button(page, '保存草稿').isEnabled(), true)
  assert.equal(await page.locator('.save-state[data-tone="dirty"]').count(), 1)
  await screens?.('07-split-dirty.png')
  await see(page, '还有 1 处未划框文字')

  // Ctrl+S 立即保存；回执前保持“保存中”且禁用重复点击。
  const gate = Promise.withResolvers()
  let captured = false
  await page.route('**/draft', async route => {
    if (route.request().method() === 'GET') return route.continue()
    captured = true
    const response = await route.fetch()
    await gate.promise
    await route.fulfill({ response })
  }, { times: 1 })
  await page.keyboard.press('Control+s')
  await see(page, '正在保存…')
  await page.waitForTimeout(80)
  assert.equal(await button(page, '保存中…').isDisabled(), true)
  assert.equal(captured, true)
  gate.resolve()
  await see(page, '已保存 · 第 2 版')
  assert.equal(await button(page, '保存草稿').count(), 0)
  const current = await api.draft(attemptPath(task) + '/draft')
  assert.equal(current.body.revision, 2)

  // 已保存时再按 Ctrl+S 不产生新版本或请求。
  let writes = 0
  page.on('request', request => { if (request.url().endsWith('/draft') && request.method() !== 'GET') writes++ })
  await page.keyboard.press('Control+s')
  await page.waitForTimeout(260)
  assert.equal(writes, 0)

  // 未满足提交条件时仍可定位，并在目标位置显示原因。
  await button(page, '定位提交区').click()
  await page.waitForFunction(() => document.querySelector('.submission-end')?.getAttribute('data-located') === 'true')
  await see(page, '还有 1 处未划框文字')
  await waitLocatedGone(page)
  await button(page, '撤销删除').click()
  await see(page, '本页有未保存的修改')
  await button(page, '保存草稿').click()
  await see(page, '已保存 · 第 3 版')
}

async function checkResponsive(page) {
  const sizes = [[1280, 720], [1366, 768], [1440, 900], [1536, 864], [1920, 1080], [2560, 1440], [1024, 700], [768, 800], [390, 844]]
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(110)
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    assert.ok(overflow <= 1, '横向溢出 ' + width + 'x' + height + ': ' + overflow)
    assert.equal(await button(page, '定位提交区').count(), 1)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
}

async function checkThemeAndSubmitted(browser, page, screens) {
  const before = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  await page.locator('[data-settings-trigger]').first().click()
  await page.getByRole('dialog', { name: '设置' }).waitFor()
  await page.getByRole('tab', { name: '外观' }).click()
  await page.getByRole('radiogroup', { name: '主题模式' }).getByRole('radio', { name: '深色' }).click()
  await page.getByRole('button', { name: '关闭设置' }).click()
  await page.getByRole('dialog', { name: '设置' }).waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  const after = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  assert.notEqual(after, before)
  await page.evaluate(() => window.scrollTo(0, 0))
  await screens?.('10-dark-workspace.png')
  await page.reload()
  // M6-09B：刷新保留项目空间；通过工作空间切换器回个人首页，再保存深色首页截图。
  await page.locator('.topbar, .rail, .mobile-bar').first().waitFor()
  await page.getByRole('button', { name: '切换工作空间' }).click()
  await page.getByRole('menuitem', { name: /个人工作空间/ }).click()
  await page.getByRole('heading', { name: 'annotator_a', exact: true }).waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  await screens?.('11-dark-home.png')
  await page.getByLabel('账号').count().then(n => assert.equal(n, 0))
  // 回到项目，确认提交记录只读视图没有保存或定位入口。
  await button(page, '进入项目').first().click()
  await button(page, '我的任务').click()
  await button(page, '刷新列表').click()
  const done = page.locator('.row').filter({ has: page.getByRole('button', { name: '查看已提交', exact: true }) }).first()
  await done.waitFor()
  await done.getByRole('button', { name: '查看已提交', exact: true }).click()
  await page.getByText(/已提交 · 第/).first().waitFor()
  assert.equal(await button(page, '定位提交区').count(), 0)
  assert.equal(await button(page, '保存草稿').count(), 0)
  // 访问登录页时保留访客深色主题截图。
  await page.evaluate(() => {
    const key = Object.keys(localStorage).find(k => k.startsWith('legal-annotation.preferences.'))
    const prefs = JSON.parse(localStorage.getItem(key))
    localStorage.setItem('legal-annotation.preferences.visitor', JSON.stringify({ ...prefs, theme: 'dark' }))
  })
  await button(page, '退出登录').click()
  await button(page, '登录').waitFor()
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark')
  await screens?.('12-dark-login.png')
}

export async function checkM606Ui(browser, base, accounts) {
  const screensDir = process.env.M606_SCREEN_DIR
  if (screensDir) mkdirSync(screensDir, { recursive: true })
  const rawShot = async (target, name) => {
    if (screensDir) await target.screenshot({ path: join(screensDir, name), fullPage: false })
  }
  if (screensDir) {
    const loginContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const login = await loginContext.newPage()
    await login.goto(base)
    await login.locator('.login-panel').waitFor()
    await login.waitForTimeout(550)
    await rawShot(login, '01-login-light.png')
    await loginContext.close()
  }
  const { context: mc, page: mp } = await openActor(browser, base, accounts, 'manager')
  const { context: bc, page: bp } = await openActor(browser, base, accounts, 'annotator_b')
  const { context: ac, page } = await openActor(browser, base, accounts, 'annotator_a')
  const screens = async (name, opts = {}) => {
    if (!screensDir) return
    await page.waitForTimeout(450)
    if (opts.element) await page.locator('.segmentation .columns > section').last().screenshot({ path: join(screensDir, name) })
    else await rawShot(page, name)
  }
  try {
    await screens('02-home-light.png')
    const users = { manager: client(base, accounts.project, mp), a: client(base, accounts.project, page), b: client(base, accounts.project, bp) }
    const title = 'M6-06 定位与保存验收 ' + Date.now()
    const { pair } = await newRound(users, accounts, title, text, 'v1.2')
    const task = pair[0]
    assert.ok(text.length > 220)
    const spans = [
      { id: randomUUID(), start: 0, end: 128, kind: 'pending', label: null, unit_id: null },
      { id: randomUUID(), start: 128, end: text.length, kind: 'pending', label: null, unit_id: null },
    ]
    const created = await users.a.draft(attemptPath(task) + '/draft', 'POST', { 'If-None-Match': '*' }, {
      graph: { ...task.initial_draft.graph, spans }, layout: {},
    })
    assert.equal(created.status, 201)
    await openTask(page, title, () => screens('03-tasks-light.png'))
    await see(page, '已保存 · 第 1 版')
    await screens('04-sidebar-expanded.png')
    await checkSaveStates(page, users.a, task, screens)
    await screens('06-split-saved.png')
    await page.reload()
    await page.locator('.topbar, .rail, .mobile-bar').first().waitFor()
    await openTask(page, title)
    await see(page, '已保存 · 第 3 版')
    assert.equal(await page.locator('.segment-row').count(), 2)
    await page.evaluate(() => window.scrollTo(0, 0))
    await checkLocate(page, screens)
    await checkResponsive(page)
    await checkThemeAndSubmitted(browser, page, screens)
    await mp.getByRole('button', { name: '进入项目' }).first().click()
    await mp.locator('.page').waitFor()
    await mp.waitForTimeout(500)
    await rawShot(mp, '13-project-workspace.png')
    await ac.close()
  } finally {
    await Promise.allSettled([ac.close(), mc.close(), bc.close()])
  }
  console.log('PASS M6-06 定位、保存状态、品牌、深色主题与区间布局')
}
