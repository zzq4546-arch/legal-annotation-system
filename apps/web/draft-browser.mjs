import assert from 'node:assert/strict'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()
const see = (page, text) => page.getByText(text, { exact: true }).first().waitFor()
const saved = (page, n) => see(page, '已保存 · 第 ' + n + ' 版')

export { button, click, see, saved, openEditor }

async function openEditor(page) {
  // M6-09B：地址路由保留当前项目空间；刷新/直接打开项目地址后已在工作空间，只有停在个人首页时才点击“进入项目”。
  const project = page.getByRole('article').filter({ hasText: '法律论证试点项目' })
  // 注意：本账号在既有回归中可能处于窄屏布局（.mobile-bar，导航抽屉未打开时切换器不可见），
  // 因此以三种导航根元素或首页项目卡片判定页面就绪，而不是依赖切换器按钮可见。
  await page.locator('.topbar, .rail, .mobile-bar').first().or(project).first().waitFor()
  if (await project.count()) await click(project, '进入项目')
  await click(page, '继续标注')
  await click(page, '开始切分')
}

async function save(page, expectedStatus) {
  const response = page.waitForResponse(r => r.url().endsWith('/draft') && r.request().method() !== 'GET')
  await click(page, '保存草稿')
  assert.equal((await response).status(), expectedStatus)
}

// 两个标签页共享甲的登录会话，乙在另一个隔离的浏览器环境。甲的第一轮已有两段未保存的切分。
export async function checkManualDrafts({ a, b }) {
  await save(a, 201)
  await saved(a, 1)
  assert.equal(await button(a, '保存草稿').count(), 0)
  await a.locator('.save-state[data-tone="saved"]').waitFor()
  const originalIds = await a.locator('.segment-row').evaluateAll(rows => rows.map(row => row.id))
  await a.reload()
  await openEditor(a)
  await saved(a, 1)
  await see(a, '我的区间 · 2')
  assert.deepEqual(await a.locator('.segment-row').evaluateAll(rows => rows.map(row => row.id)), originalIds)

  await click(b, '返回任务')
  await click(b, '开始切分')
  await see(b, '尚未创建草稿')
  await see(b, '我的区间 · 0')

  const peer = await a.context().newPage()
  peer.setDefaultTimeout(8000)
  await peer.goto(a.url())
  await openEditor(peer)
  await saved(peer, 1)
  await click(peer, '删除区间 1')
  await click(a, '删除区间 2')
  await save(a, 200)
  await saved(a, 2)
  await save(peer, 412)
  await see(peer, '服务器最新 · 第 2 版')
  const lists = peer.locator('.version-list')
  assert.match(await lists.first().innerText(), /原告已履行义务。/)
  assert.match(await lists.last().innerText(), /本院认为，/)
  assert.equal(await button(peer, '保存草稿').count(), 0)
  await see(peer, '版本冲突 · 已暂停保存')
  assert.equal(await button(peer, '删除区间 1').isDisabled(), true)
  if (process.env.M1_LAYOUT) await peer.screenshot({ path: '../../.local/draft-conflict.png', fullPage: true })
  await peer.setViewportSize({ width: 390, height: 844 })
  assert.ok(await peer.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  peer.once('dialog', dialog => dialog.dismiss())
  await click(peer, '采用最新版')
  await see(peer, '本页未保存')
  await click(peer, '在最新版上重做')
  await see(peer, '本页原副本')
  await see(peer, '区间 1 · [5, 10)')
  await click(peer, '删除区间 1')
  await see(peer, '本页有未保存的修改')
  await save(peer, 200)
  await saved(peer, 3)
  await peer.reload()
  await openEditor(peer)
  await saved(peer, 3)
  await see(peer, '我的区间 · 0')
  await peer.close()

  await click(a, '删除区间 1')
  await click(a, '撤销删除')
  await saved(a, 2)
  await click(a, '删除区间 1')
  await save(a, 412)
  await see(a, '服务器最新 · 第 3 版')
  a.once('dialog', dialog => dialog.accept())
  await click(a, '采用最新版')
  await saved(a, 3)
  await see(a, '我的区间 · 0')
  console.log('通过：手动保存、刷新恢复原 ID、双人隔离、双页冲突对照、取消覆盖、重做、删空保存及采用最新版')
}
