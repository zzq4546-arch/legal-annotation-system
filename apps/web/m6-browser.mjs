import assert from 'node:assert/strict'

// M6-03 界面回归：设置、导航切换、统一上传和窄屏适配。只在隔离数据库的合成数据上运行。
const forbiddenCopy = [
  '未选择文件', 'PDF / DOCX ≤ 10 MiB · UTF-8 TXT ≤ 2 MiB', '最多 20 份，共 50 MiB',
  '上传并开始解析', '后端和数据库连接正常', '上次检查时间', '正在检查连接',
  '首次设置或找回密码', '停止编辑 0.8 秒后自动保存',
]

async function loginPage(context, base, accounts, login) {
  const page = await context.newPage()
  page.setDefaultTimeout(9000)
  page.on('pageerror', error => { throw error })
  await page.goto(base)
  await page.getByLabel('账号', { exact: true }).fill(login)
  await page.getByLabel('密码', { exact: true }).fill(accounts[login])
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await page.getByRole('heading', { name: login, exact: true }).waitFor()
  return page
}

async function enterProject(page) {
  await page.getByRole('button', { name: '进入项目' }).first().click()
  await page.locator('.rail, .topbar').first().waitFor()
}

async function signInToProject(context, base, accounts, login) {
  const page = await loginPage(context, base, accounts, login)
  await enterProject(page)
  return page
}

async function openSettings(page) {
  await page.locator('[data-settings-trigger]').first().click()
  await page.getByRole('dialog', { name: '设置' }).waitFor()
}

async function closeSettings(page) {
  await page.getByRole('button', { name: '关闭设置' }).click()
  await page.getByRole('dialog', { name: '设置' }).waitFor({ state: 'hidden' })
}

async function switchLayout(page, label) {
  await openSettings(page)
  await page.getByRole('radio', { name: label }).click()
  await closeSettings(page)
}

async function checkSettingsAndFocus(page) {
  await page.getByRole('button', { name: '账户菜单：manager' }).click()
  assert.equal(await page.getByRole('menuitem').count(), 3)
  await page.keyboard.press('Escape')
  await page.waitForTimeout(70)
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), '账户菜单：manager')
  await page.getByRole('button', { name: '账户菜单：manager' }).click()
  await page.getByRole('menuitem', { name: '快捷键' }).click()
  await page.getByRole('dialog', { name: '设置' }).waitFor()
  assert.equal(await page.getByRole('tab', { name: '快捷键' }).getAttribute('aria-selected'), 'true')
  for (let i = 0; i < 20; i++) {
    await page.keyboard.press('Tab')
    assert.ok(await page.evaluate(() => !!document.activeElement?.closest('.settings-dialog')))
  }
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: '设置' }).waitFor({ state: 'hidden' })
  await page.waitForTimeout(80)
  assert.ok(await page.evaluate(() => document.activeElement?.hasAttribute('data-settings-trigger')))
}

async function checkAppearanceAndEditor(page) {
  await openSettings(page)
  await page.getByRole('tab', { name: '外观' }).click()
  await page.getByRole('radiogroup', { name: '界面字号' }).getByRole('radio', { name: '大' }).click()
  await page.getByRole('tab', { name: '编辑器' }).click()
  await page.getByRole('radiogroup', { name: '正文字号' }).getByRole('radio', { name: '特大' }).click()
  await page.getByRole('radiogroup', { name: '正文行距' }).getByRole('radio', { name: '宽松' }).click()
  await page.getByRole('radiogroup', { name: '阅读字体' }).getByRole('radio', { name: '楷体' }).click()
  await page.getByRole('tab', { name: '常规' }).click()
  await page.getByRole('radio', { name: '顶部导航' }).click()
  await closeSettings(page)
  assert.equal(await page.locator('.topbar').count(), 1)
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).fontSize), '15.5px')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.readingFont), 'kai')
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--reading-size').trim()), '22px')
  await page.keyboard.press('Control+k')
  await page.getByRole('searchbox', { name: '搜索功能' }).fill('标注指南')
  await page.keyboard.press('Enter')
  await page.getByRole('heading', { name: /标注指南/ }).waitFor()
  const reading = page.locator('.reading').first()
  assert.equal(await reading.evaluate(el => getComputedStyle(el).fontSize), '22px')
  assert.ok((await reading.evaluate(el => getComputedStyle(el).fontFamily)).includes('KaiTi'))
  assert.equal(await reading.evaluate(el => parseFloat(getComputedStyle(el).lineHeight)), 46.2)
  assert.equal(await page.getByRole('button', { name: '恢复正文字号' }).getAttribute('aria-pressed'), 'true')
  await page.getByRole('button', { name: '恢复正文字号' }).click()
  assert.equal(await reading.evaluate(el => getComputedStyle(el).fontSize), '18px')
}

async function selectDocumentFile(page, file) {
  await page.locator('input[type=file]').setInputFiles(file)
  await page.locator('.file-row').filter({ hasText: file.name }).waitFor()
}

// 逐帧采样几何位置，避免只断言动画结束后的截图。
async function checkMotion(page) {
  const samples = await page.evaluate(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    const rail = document.querySelector('.rail')
    const toggle = rail.querySelector('.fold')
    const icon = rail.querySelector('.nav-item svg')
    const rows = []
    function record() {
      rows.push([toggle.getBoundingClientRect().x, icon.getBoundingClientRect().x, rail.offsetWidth])
    }
    record()
    for (let i = 0; i < 10; i++) {
      toggle.click()
      const until = performance.now() + (i < 2 ? 320 : 55)
      do { await frame(); record() } while (performance.now() < until)
    }
    await Promise.allSettled(document.querySelector('.app-shell').getAnimations().map(a => a.finished))
    record()
    return rows
  })
  const [x, iconX, width] = samples[0]
  assert(samples.every(([a,b]) => Math.abs(a-x)<1 && Math.abs(b-iconX)<1), '折叠开关或图标发生跳动')
  assert.equal(Math.min(...samples.map(row => row[2])), 60)
  assert.equal(samples.at(-1)[2], width)
  await openSettings(page)
  await closeSettings(page)
  await openSettings(page)
  await page.getByRole('tab',{ name:'编辑器' }).click()
  await page.getByRole('tabpanel').getByText('阅读字体',{exact:true}).first().waitFor()
  await closeSettings(page)
  await page.locator('.settings-backdrop').waitFor({state:'detached'})
  await page.emulateMedia({reducedMotion:'reduce'})
  await page.locator('.fold').click()
  assert.equal(await page.locator('.app-shell').evaluate(el => el.getAnimations().length), 0)
  await page.locator('.fold').click()
  await page.emulateMedia({reducedMotion:'no-preference'})
  console.log('PASS M6-04 侧栏十次反向、设置重开与系统减少动态效果')
}

async function checkPreservingFormState(page, dialogs) {
  await switchLayout(page, '侧边栏')
  await page.getByRole('button', { name: '文书导入', exact: true }).click()
  const txt = { name: '界面验收.txt', mimeType: 'text/plain', buffer: Buffer.from('前言\n本院认为，原告已履行义务。\n判决如下') }
  await selectDocumentFile(page, txt)
  await page.getByLabel('案号（选填）').fill('M6-ABC')
  await switchLayout(page, '顶部导航')
  assert.equal(await page.locator('.file-row').filter({ hasText: txt.name }).count(), 1)
  assert.equal(await page.getByLabel('案号（选填）').inputValue(), 'M6-ABC')
  assert.equal(await page.getByLabel('文书标题', { exact: true }).inputValue(), '界面验收')
  assert.equal(dialogs.length, 0)
  await switchLayout(page, '侧边栏')
  assert.equal(await page.locator('.file-row').filter({ hasText: txt.name }).count(), 1)
  await page.getByRole('button', { name: '收起侧栏' }).click()
  await page.locator('.rail[data-collapsed="true"]').waitFor()
  await page.reload()
  // M6-09B：刷新后保持同一项目空间（不再回到个人首页），因此直接等待工作空间就绪。
  await page.locator('.topbar, .rail, .mobile-bar').first().waitFor()
  await page.locator('.rail[data-collapsed="true"]').waitFor()
  await page.getByRole('button', { name: '展开侧栏' }).click()
  await page.locator('.rail[data-collapsed="false"]').waitFor()
}

async function checkUploadUi(page) {
  await page.getByRole('button', { name: '文书导入', exact: true }).click()
  const body = await page.locator('body').innerText()
  for (const phrase of forbiddenCopy) assert.equal(body.includes(phrase), false, '仍显示: ' + phrase)
  await page.getByRole('button', { name: '预览正文', exact: true }).click()
  await page.locator('.file-error').filter({ hasText: '请选择文件' }).waitFor()
  assert.ok(await page.locator('.file-drop').evaluate(el => el === document.activeElement))
  const txt = { name: '上传验收.txt', mimeType: 'text/plain', buffer: Buffer.from('前言\n本院认为，原告已履行义务。\n判决如下') }
  await selectDocumentFile(page, txt)
  assert.equal(await page.locator('.file-error').count(), 0)
  assert.equal(await page.locator('input[name=title]').inputValue(), '上传验收')
  await page.getByRole('button', { name: '移除 上传验收.txt' }).click()
  await page.locator('.file-row').waitFor({ state: 'detached' })
  await selectDocumentFile(page, txt)
  const invalid = { name: 'bad.md', mimeType: 'text/markdown', buffer: Buffer.from('x') }
  await page.locator('input[type=file]').setInputFiles(invalid)
  await page.locator('.file-error').filter({ hasText: '暂不支持该文件格式，请选择 PDF、DOCX 或 TXT' }).waitFor()
  assert.equal(await page.locator('.file-row').count(), 1)
  await page.locator('input[type=file]').setInputFiles({ name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) })
  await page.locator('.file-error').filter({ hasText: '文件内容为空，请重新选择' }).waitFor()
  await page.locator('input[type=file]').setInputFiles({ name: 'huge.pdf', mimeType: 'application/pdf', buffer: Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(10 * 1024 * 1024)]) })
  await page.locator('.file-error').filter({ hasText: '文件过大，请选择不超过 10 MB 的 PDF 文件' }).waitFor()
  await page.locator('input[type=file]').setInputFiles({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('broken') })
  await page.locator('.file-error').filter({ hasText: '无法读取该文件，请检查文件是否完整' }).waitFor()
  await page.getByRole('button', { name: '预览正文', exact: true }).click()
  await page.getByLabel('预览原文').waitFor()
  await page.getByRole('button', { name: '取消预览', exact: true }).click()
  await page.getByRole('button', { name: '批量导入', exact: true }).click()
  assert.equal(await page.getByRole('button', { name: '上传并开始解析', exact: true }).count(), 0)
  await page.getByRole('button', { name: '上传', exact: true }).click()
  await page.locator('.file-error').filter({ hasText: '请选择文件' }).waitFor()
  await page.locator('input[type=file]').setInputFiles(Array.from({ length: 21 }, (_, i) => ({ name: 'm' + i + '.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })))
  await page.locator('.file-error').filter({ hasText: '一次最多上传 20 份文件' }).waitFor()
  await page.locator('input[type=file]').setInputFiles([txt, { name: 'second.txt', mimeType: 'text/plain', buffer: Buffer.from('第二份') }])
  await page.locator('.file-row').filter({ hasText: 'second.txt' }).waitFor()
  assert.ok((await page.locator('.file-list-head').innerText()).includes('已选 2 份'))
  await page.locator('input[type=file]').setInputFiles({ name: 'third.txt', mimeType: 'text/plain', buffer: Buffer.from('第三份') })
  await page.locator('.file-row').filter({ hasText: 'third.txt' }).waitFor()
  assert.equal(await page.locator('.file-row').count(), 3)
  await page.getByRole('button', { name: '移除 second.txt' }).click()
  assert.deepEqual(await page.locator('input[type=file]').evaluate(el => Array.from(el.files, f => f.name)), [txt.name,'third.txt'])
  await page.locator('.file-row').filter({ hasText: 'second.txt' }).waitFor({ state: 'detached' })
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.locator('.file-row').waitFor({ state: 'detached' })
  await page.evaluate(() => {
    const input = document.querySelector('input[type=file]')
    const dt = new DataTransfer()
    for (let i = 0; i < 6; i++) dt.items.add(new File([new Uint8Array(9 * 1024 * 1024)], 'big' + i + '.txt'))
    input.files = dt.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await page.locator('.file-error').filter({ hasText: '所选文件总大小超过限制，请减少文件' }).waitFor()
  await page.getByRole('button', { name: '标注指南', exact: true }).click()
  await page.getByRole('button', { name: '发布新版本', exact: true }).click()
  await page.getByLabel('从原件发布指南').check()
  await page.getByLabel('版本号', { exact: true }).fill('ui-check')
  await page.getByRole('button', { name: '确认发布', exact: true }).click()
  await page.locator('.file-error').filter({ hasText: '请选择文件' }).waitFor()
}

async function checkPersistence(page, context, base, accounts) {
  await openSettings(page)
  await page.getByRole('tab', { name: '编辑器' }).click()
  await page.getByRole('radiogroup', { name: '阅读字体' }).getByRole('radio', { name: '楷体' }).click()
  await page.getByRole('tab', { name: '常规' }).click()
  await page.getByRole('radio', { name: '顶部导航' }).click()
  await closeSettings(page)
  await page.getByRole('button', { name: '账户菜单：manager' }).click()
  await page.getByRole('menuitem', { name: '退出登录' }).click()
  await page.getByRole('button', { name: '登录', exact: true }).waitFor()
  let other = await signInToProject(context, base, accounts, 'annotator_a')
  assert.equal(await other.locator('.rail').count(), 1)
  assert.equal(await other.evaluate(() => document.documentElement.dataset.readingFont), 'serif')
  await other.getByRole('button', { name: '退出登录', exact: true }).click()
  await other.getByRole('button', { name: '登录', exact: true }).waitFor()
  await other.close()
  const again = await signInToProject(context, base, accounts, 'manager')
  assert.equal(await again.locator('.topbar').count(), 1)
  assert.equal(await again.evaluate(() => document.documentElement.dataset.readingFont), 'kai')
  const key = await again.evaluate(() => Object.keys(localStorage).find(k => (localStorage.getItem(k) ?? '').includes('"readingFont":"kai"')))
  await again.evaluate(k => localStorage.setItem(k, '{broken'), key)
  await again.reload()
  await again.locator('.topbar, .rail, .mobile-bar').first().waitFor()
  assert.equal(await again.locator('.rail').count(), 1)
  assert.equal(await again.evaluate(() => document.documentElement.dataset.readingFont), 'serif')
  return again
}

async function checkDisabledStorage(browser, base, accounts) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addInitScript(() => {
    Storage.prototype.getItem = function () { throw new DOMException('denied', 'SecurityError') }
    Storage.prototype.setItem = function () { throw new DOMException('denied', 'SecurityError') }
  })
  try {
    const page = await signInToProject(context, base, accounts, 'manager')
    await switchLayout(page, '顶部导航')
    assert.equal(await page.locator('.topbar').count(), 1)
    await switchLayout(page, '侧边栏')
    assert.equal(await page.locator('.rail').count(), 1)
  } finally { await context.close() }
}

async function checkResponsive(page, dialogs) {
  const widths = [1920, 1440, 1366, 1280, 1024, 768, 390]
  await page.getByRole('button', { name: '文书导入', exact: true }).click()
  for (const width of widths) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 })
    await page.waitForTimeout(120)
    if (width <= 960) await page.locator('.mobile-bar').waitFor()
    const extra = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(extra <= 1, '横向溢出 ' + width + ': ' + extra)
  }
  assert.equal(await page.locator('.rail').count(), 0)
  await page.getByRole('button', { name: '打开导航' }).click()
  await page.getByRole('dialog', { name: '项目导航' }).waitFor()
  await page.getByRole('dialog', { name: '项目导航' }).getByRole('button', { name: '标注指南', exact: true }).click()
  await page.getByRole('heading', { name: /标注指南/ }).waitFor()
  assert.equal(await page.getByRole('dialog', { name: '项目导航' }).count(), 0)
  await page.getByRole('button', { name: '打开导航' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: '项目导航' }).waitFor({ state: 'hidden' })
  await page.locator('.drawer-layer').waitFor({state:'detached'})
  await switchLayout(page, '顶部导航')
  await page.waitForTimeout(120)
  assert.equal(await page.locator('.topbar').count(), 1)
  await page.getByRole('button', { name: '切换功能' }).click()
  assert.ok(await page.getByRole('menuitem').count() >= 2)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 1440, height: 900 })
  assert.equal(await page.locator('.topbar').count(), 1)
  await switchLayout(page, '侧边栏')
  assert.equal(dialogs.length, 0)
}

async function checkMotionAndReset(page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openSettings(page)
  await page.getByRole('radiogroup', { name: '动画效果' }).getByRole('radio', { name: '关闭' }).click()
  await closeSettings(page)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.motion), 'off')
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.nav-item')).transitionDuration), '0s')
  await openSettings(page)
  await page.getByRole('button', { name: /恢复默认设置/ }).click()
  await closeSettings(page)
  assert.equal(await page.evaluate(() => document.documentElement.dataset.motion), 'full')
  assert.equal(await page.evaluate(() => document.documentElement.dataset.navigation), 'sidebar')
  assert.equal(await page.locator('.rail').count(), 1)
}

export async function checkM6Ui(browser, base, accounts) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const dialogs = []
  try {
    let page = await signInToProject(context, base, accounts, 'manager')
    page.on('dialog', dialog => { dialogs.push(dialog.message()); dialog.dismiss() })
    await checkMotion(page)
    await checkSettingsAndFocus(page)
    await checkAppearanceAndEditor(page)
    await checkPreservingFormState(page, dialogs)
    await checkUploadUi(page)
    page = await checkPersistence(page, context, base, accounts)
    await checkResponsive(page, dialogs)
    await checkMotionAndReset(page)
  } finally {
    await context.close()
  }
  await checkDisabledStorage(browser, base, accounts)
  console.log('PASS M6-03 设置、导航、统一上传、阅读偏好与响应式界面')
}
