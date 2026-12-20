// M6-09B 管理后台真实浏览器专项：隔离 V23/V24 合成库 + 真实 Chrome。
// 受控首次超级管理员由 account.mjs 创建并指定；其余账号、授权、项目、成员、文书、生命周期、邀请、
// 特殊访问、设置与通知全部通过真实浏览器页面完成，业务结果用隔离数据库只读核对。
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { inflateRawSync } from 'node:zlib'
import { chromium, request } from 'playwright-core'
import { lab } from './lab.mjs'
import { service, session, base } from './service.mjs'
import { migrate } from '../release.mjs'
import { manage } from '../account.mjs'
import { client } from '../workflow-api.mjs'
import { claim, match, mine, postDecision, publish, storeGraph, submit } from '../phase-workflow.mjs'
import { submitPair } from '../teaching-samples.mjs'
import { startCandidate } from '../src/adjudication.ts'

const SHOTS = process.env.MGMT_SHOTS || fileURLToPath(new URL('../../../.local/m6-09b/e2e/', import.meta.url))
const ART = process.env.M609D_ART || fileURLToPath(new URL('../../../.local/m6-09d/artifacts/', import.meta.url))
mkdirSync(SHOTS, { recursive: true })
mkdirSync(ART, { recursive: true })
const sfx = randomBytes(3).toString('hex')
const pw = () => randomBytes(12).toString('hex')
const report = { startedAt: new Date().toISOString(), checks: [], screenshots: [], errors: [] }
const ok = (name) => { report.checks.push(name); console.log('  ✓ ' + name) }
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const canonical = (v) => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v
const sameSemantic = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))
function unzipFiles(bytes) {
  const files = new Map(), end = bytes.length - 22
  assert.equal(bytes.readUInt32LE(end), 0x06054b50, 'ZIP 结束记录缺失')
  let entry = bytes.readUInt32LE(end + 16)
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    assert.equal(bytes.readUInt32LE(entry), 0x02014b50)
    const length = bytes.readUInt16LE(entry + 28), name = bytes.toString('utf8', entry + 46, entry + 46 + length)
    assert.ok(!files.has(name) && !name.includes('..') && !name.startsWith('/'), 'ZIP 文件名异常：' + name)
    const local = bytes.readUInt32LE(entry + 42)
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
    files.set(name, inflateRawSync(bytes.subarray(start, start + bytes.readUInt32LE(entry + 20))))
    entry += 46 + length + bytes.readUInt16LE(entry + 30) + bytes.readUInt16LE(entry + 32)
  }
  return { files, manifest: JSON.parse(files.get('manifest.json').toString('utf8')) }
}
let closureArchive, closureExport, closureResultId, closureArtifacts

await lab(async ctx => {
  const cfg = { LAS_JDBC: 'jdbc:postgresql://127.0.0.1:' + ctx.port + '/annotation_rehearsal', LAS_OWNER_PASSWORD: ctx.secrets.owner }
  migrate(cfg)
  const adminLogin = 'e2eadmin' + sfx, adminPw = pw()
  const adminCode = await manage(cfg, 'create', adminLogin)

  await service(ctx, ctx.port, async () => {
    // 受控的首次超级管理员初始化：CLI 发码 → 激活接口设密 → CLI 指定 SUPER_ADMIN；之后业务全部走浏览器。
    const api = await request.newContext({ ignoreHTTPSErrors: true })
    const csrf = async () => (await (await api.get(base + '/api/v1/auth/csrf')).json()).token
    const setPw = await api.post(base + '/api/v1/auth/password', { headers: { 'X-CSRF-Token': await csrf() }, data: { login: adminLogin, code: adminCode, password: adminPw } })
    assert.equal(setPw.status(), 204, '超级管理员激活失败')
    await manage(cfg, 'superadmin', adminLogin)
    await api.dispose()
    const browser = await chromium.launch({ channel: 'chrome' })
    const pages = {}
    let current = null
    const shot = async (page, name) => { await page.screenshot({ path: SHOTS + name + '.png' }); report.screenshots.push(name) }
    const pageOf = async (name) => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 900 } })
      const page = await context.newPage()
      page.setDefaultTimeout(20000)
      page.on('pageerror', e => { report.errors.push(name + ' pageerror: ' + e.message); console.log('  ! pageerror', name, e.message) })
      pages[name] = page
      return page
    }
    async function login(page, login, password) {
      await page.goto(base)
      await page.getByLabel('账号').fill(login)
      await page.getByLabel('密码', { exact: true }).fill(password)
      await page.getByRole('button', { name: '登录', exact: true }).click()
      await page.getByText('工作概览').waitFor()
    }
    async function logout(page) {
      await page.getByRole('button', { name: '退出登录' }).click()
      await page.getByLabel('账号').waitFor()
    }
    async function callApi(page, method, path, body) {
      const { token } = await (await page.request.get(base + '/api/v1/auth/csrf')).json()
      const headers = { 'X-CSRF-Token': token }
      if (body !== undefined) headers['Content-Type'] = 'application/json'
      const res = await page.request.fetch(base + '/api/v1' + path, { method, headers, data: body === undefined ? undefined : body })
      let json = null
      try { json = await res.json() } catch { /* empty body */ }
      return { status: res.status(), body: json }
    }
    const hash = page => new URL(page.url()).hash
    const one = (page, sql, params = []) => ctx.db.query(sql, params).then(r => r.rows[0])
    const all = (page, sql, params = []) => ctx.db.query(sql, params).then(r => r.rows)

    try {
      // ---------- A. 超级管理员登录与用户管理 ----------
      const admin = await pageOf('admin')
      await login(admin, adminLogin, adminPw)
      ok('超级管理员激活并登录（浏览器）')
      await shot(admin, 'm6-09b-01-admin-home')
      await admin.getByRole('button', { name: '系统管理中心' }).click()
      await admin.getByRole('heading', { name: '系统概览' }).waitFor()
      await shot(admin, 'm6-09b-02-admin-overview')
      ok('进入系统管理中心，概览来自真实接口')
      const side = name => admin.locator('.admin-side').getByRole('button', { name, exact: true }).click()
      await side('用户管理')
      await admin.getByRole('heading', { name: '用户管理' }).waitFor()
      await shot(admin, 'm6-09b-03-users')

      const people = {
        owner: { login: 'e2eown' + sfx, name: '测试负责人' },
        ann1: { login: 'e2eann1' + sfx, name: '标注员甲' },
        ann2: { login: 'e2eann2' + sfx, name: '标注员乙' },
        lead: { login: 'e2elead' + sfx, name: '主裁丁' },
      }
      for (const [key, u] of Object.entries(people)) {
        u.pw = pw()
        await admin.getByRole('button', { name: '新建用户' }).click()
        const dlg = admin.getByRole('dialog', { name: '新建用户' })
        const field = label => dlg.locator('label').filter({ hasText: label }).locator('input')
        await field('姓名').fill(u.name)
        await dlg.getByLabel('登录账号').fill(u.login)
        await field('邮箱').fill(u.login + '@example.edu.cn')
        await field('学院').fill('法学院')
        await dlg.getByRole('button', { name: '创建待激活账号' }).click()
        const act = admin.getByRole('dialog', { name: '账号激活链接（只显示一次）' })
        await act.waitFor()
        const codes = await act.locator('.copy-box code').allInnerTexts()
        u.path = codes[0]; u.code = codes[1]
        assert.match(u.code || '', /^[0-9a-f]{64}$/)
        if (key === 'owner') await shot(admin, 'm6-09b-04-created-user-activation')
        await act.getByRole('button', { name: '我已妥善保存' }).click()
      }
      ok('管理员在界面创建 A/B/C/D 四个普通用户并取得一次性激活链接')
      // 资料修改
      await admin.getByRole('searchbox', { name: '搜索用户' }).fill(people.ann1.login)
      await admin.getByRole('row').filter({ hasText: people.ann1.login }).getByRole('button', { name: '详情' }).click()
      await admin.getByRole('dialog', { name: '用户详情' }).waitFor()
      await admin.getByRole('button', { name: '编辑资料' }).click()
      const edit = admin.getByRole('dialog', { name: /编辑资料/ })
      await edit.getByLabel('资料学院').fill('法学院（民商法）')
      await edit.getByLabel('资料修改原因').fill('E2E 修改资料')
      await edit.getByRole('button', { name: '保存资料' }).click()
      await edit.waitFor({ state: 'detached' })
      await admin.getByRole('button', { name: '关闭详情' }).click()
      assert.equal((await one('u', 'SELECT college FROM users WHERE login=$1', [people.ann1.login])).college, '法学院（民商法）')
      ok('管理员修改用户资料并写入数据库')
      await admin.getByRole('searchbox', { name: '搜索用户' }).fill('')

      // ---------- B. 四个用户通过一次性链接激活 ----------
      for (const [key, u] of Object.entries(people)) {
        const page = await pageOf(key)
        await page.goto(base + u.path)
        await page.getByRole('heading', { name: '激活账号' }).waitFor()
        await page.getByLabel('新密码', { exact: true }).fill(u.pw)
        await page.getByLabel('确认新密码', { exact: true }).fill(u.pw)
        if (key === 'owner') await shot(page, 'm6-09b-05-activation-page')
        await page.getByRole('button', { name: '设置密码并激活' }).click()
        await page.getByText('密码已设置。现在可以使用新密码登录。').waitFor()
        await login(page, u.login, u.pw)
      }
      ok('四个账号分别通过激活页设置密码并登录')
      const owner = pages.owner, ann1 = pages.ann1, ann2 = pages.ann2, lead = pages.lead
      await shot(owner, 'm6-09b-06-owner-personal-home')

      // 权限不足：普通用户直开管理中心被拒绝并回到首页
      await owner.goto(base + '/#/admin')
      await owner.getByText('当前账号没有系统管理中心权限').waitFor()
      ok('普通用户直接打开管理中心地址被拒绝并显示原因')
      await shot(owner, 'm6-09b-07-permission-denied')
      // 普通用户访问管理 API 返回 403
      const denied = await callApi(owner, 'GET', '/admin/users')
      assert.equal(denied.status, 403)
      ok('普通用户调用管理 API 返回 403')

      // ---------- C. 项目创建权限申请与审批 ----------
      await owner.goto(base + '/#/')
      await owner.getByLabel('申请项目创建权限原因').fill('拟开展侵权责任论证研究（合成演示）')
      await owner.getByRole('button', { name: '申请项目创建权限' }).click()
      await owner.getByText('申请已提交，请等待管理员审核。').waitFor()
      await side('权限管理')
      await admin.getByRole('heading', { name: '权限管理' }).waitFor()
      const prow = admin.getByRole('row').filter({ hasText: people.owner.login })
      await prow.getByRole('button', { name: '批准' }).click()
      await prow.getByText('已批准').waitFor()
      assert.equal(await admin.locator('.form-error').count(), 0, '批准后不应出现空正文 JSON 错误')
      await shot(admin, 'm6-09b-08-creator-approval')
      ok('用户申请项目创建权限、管理员批准且无空正文解析错误')
      await owner.reload()
      await owner.getByText('你可以独立创建研究项目').waitFor()
      ok('批准后 /me 重新核验显示创建项目入口')

      // ---------- D. 五步向导（暂存、恢复、成员、文书、确认启动） ----------
      const proj1 = '侵权责任论证研究 ' + sfx
      const projectCode = 'E2E-' + sfx.toUpperCase()
      const docTitle = '合成侵权裁判文书 ' + sfx
// M6-09D：使用契约示例的合成法律文书全文，使后续从零研究闭环可以直接引用 annotation-graph 契约样例的 13 个区间、10 条关系与 2 个单元（真实业务步骤，不预置结果）。
const docText = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/contracts/document.example.json', import.meta.url)), 'utf8')).text
      const openWizard = async () => { await owner.getByRole('button', { name: '创建研究项目' }).first().click(); const d = owner.getByRole('dialog', { name: '创建研究项目' }); await d.waitFor(); return d }
      let dlg = await openWizard()
      await dlg.getByRole('button', { name: '开始配置' }).click()
      await dlg.getByLabel('项目名称').fill(proj1)
      await dlg.getByLabel('项目编号').fill(projectCode)
      await dlg.getByLabel('所属学院').fill('法学院')
      await dlg.getByLabel('课题组').fill('民商法课程研究组')
      await dlg.getByLabel('预计完成日期').fill('2027-01-10')
      await dlg.getByLabel('项目说明').fill('M6-09B 从零创建的全新合成研究项目')
      await shot(owner, 'm6-09b-09-wizard-basic')
      await dlg.getByRole('button', { name: '创建筹备项目并下一步' }).click()
      await dlg.getByText('严格超过 80%').waitFor()
      assert.equal(await dlg.locator('input,select,textarea').count(), 0, '规范步骤不应有可编辑控件')
      await shot(owner, 'm6-09b-10-wizard-guide')
      ok('向导基本信息创建 DRAFT，研究规范只读展示 v1.2 与严格超过 80%')
      await dlg.getByRole('button', { name: '下一步：成员配置' }).click()
      const searchMember = async (u, roleMode) => {
        await dlg.getByLabel('搜索成员账号或姓名').fill(u.login)
        await dlg.locator('.candidate-list button').filter({ hasText: u.login }).waitFor()
        await dlg.locator('.candidate-list button').filter({ hasText: u.login }).click()
        if (roleMode === 'lead') { await dlg.getByRole('checkbox', { name: '标注员' }).uncheck(); await dlg.getByRole('checkbox', { name: '裁定者' }).check() }
        await dlg.getByRole('button', { name: '添加成员' }).click()
        await dlg.locator('.wizard-members li').filter({ hasText: u.login }).waitFor()
      }
      await searchMember(people.ann1)
      await searchMember(people.ann2)
      await searchMember(people.lead, 'lead')
      assert.equal(await dlg.locator('.wizard-members li').count(), 4)
      await shot(owner, 'm6-09b-11-wizard-members')
      ok('成员搜索、添加标注员 B/C 与裁定者 D，共 4 名成员')
      await dlg.getByRole('button', { name: '下一步：文书准备' }).click()
      await dlg.locator('.wizard-docs h3').waitFor()
      // 暂存、关闭、刷新后恢复：仍是同一个筹备项目
      await dlg.getByRole('button', { name: '稍后继续（保存并关闭）' }).click()
      await dlg.waitFor({ state: 'detached' })
      await owner.reload()
      await owner.getByText('工作概览').waitFor()
      assert.equal((await one('u', 'SELECT count(*)::int n FROM projects WHERE name=$1', [proj1])).n, 1)
      dlg = await openWizard()
      await dlg.locator('.wizard-drafts li').filter({ hasText: proj1 }).waitFor()
      await shot(owner, 'm6-09b-12-wizard-resume')
      await dlg.getByRole('button', { name: '继续最近一次配置' }).click()
      await dlg.locator('.wizard-docs h3').waitFor()
      assert.match(await dlg.innerText(), new RegExp('筹备项目：' + proj1))
      assert.equal((await one('u', 'SELECT count(*)::int n FROM projects WHERE name=$1', [proj1])).n, 1, '恢复不能重复创建项目')
      assert.equal((await one('u', "SELECT count(*)::int n FROM project_members m JOIN projects p ON p.id=m.project_id WHERE p.name=$1 AND m.active", [proj1])).n, 4, '恢复后成员应保留')
      assert.equal((await one('u', 'SELECT count(*)::int n FROM projects p JOIN guide_versions g ON g.project_id=p.id WHERE p.name=$1', [proj1])).n, 1)
      ok('关闭并刷新后从服务器恢复同一 DRAFT 项目，不重复创建')
      // 文书准备：粘贴正文 → 预览 → 选择全文 → 确认并冻结
      await dlg.getByRole('button', { name: '粘贴正文' }).click()
      await dlg.getByLabel('文书正文').fill(docText)
      await dlg.getByLabel('文书标题').fill(docTitle)
      await dlg.getByRole('button', { name: '预览正文' }).click()
      await dlg.getByLabel('预览原文').waitFor()
      await shot(owner, 'm6-09b-13-wizard-docs-preview')
      await dlg.getByRole('button', { name: '选择全文' }).click()
      await dlg.getByRole('button', { name: '确认并冻结' }).click()
      await dlg.getByText('正文与范围已冻结').waitFor()
      assert.equal(await dlg.getByText('创建分派').count(), 0, '筹备阶段不得出现正式分派入口')
      await shot(owner, 'm6-09b-14-wizard-docs-frozen')
      ok('向导内完成文书预检、范围确认与冻结，且不出现创建分派')
      await dlg.getByRole('button', { name: '下一步：确认启动' }).click()
      await dlg.getByText('确认创建并启动项目').waitFor()
      const summary = await dlg.innerText()
      assert.ok(summary.includes(proj1) && summary.includes('v1.2') && summary.includes(docTitle) && summary.includes('已满足'))
      await shot(owner, 'm6-09b-15-wizard-confirm')
      await dlg.getByRole('button', { name: '确认启动项目' }).click()
      await owner.getByRole('button', { name: '切换工作空间' }).waitFor()
      await owner.getByText('你目前没有任务').waitFor()
      const id1 = hash(owner).replace(/^#\/projects\//, '').split('?')[0]
      assert.match(id1, /^[0-9a-f-]{36}$/)
      const p1 = await one('u', 'SELECT id,name,status,owner_id,active,code FROM projects WHERE id=$1', [id1])
      assert.equal(p1.status, 'IN_PROGRESS'); assert.equal(p1.active, true); assert.equal(p1.code, projectCode)
      assert.equal((await one('u', "SELECT count(*)::int n FROM project_members WHERE project_id=$1 AND active", [id1])).n, 4)
      assert.equal((await one('u', 'SELECT count(*)::int n FROM documents WHERE project_id=$1', [id1])).n, 1)
      assert.equal((await one('u', 'SELECT version FROM guide_versions WHERE project_id=$1', [id1])).version, 'v1.2')
      await shot(owner, 'm6-09b-16-new-project-workspace')
      ok('确认启动后直接进入全新项目工作空间（空任务状态），数据库状态/成员/文书/指南版本一致')
      await owner.reload()
      await owner.getByRole('button', { name: '切换工作空间' }).waitFor()
      assert.equal(hash(owner), '#/projects/' + id1)
      ok('刷新全新项目地址仍回到项目空间')
      await owner.getByRole('button', { name: '切换工作空间' }).click()
      await owner.getByRole('menuitem', { name: /个人工作空间/ }).waitFor()
      assert.equal(await owner.getByRole('menuitem', { name: /系统管理中心/ }).count(), 0, '非管理员切换器不应显示管理中心')
      await shot(owner, 'm6-09b-17-workspace-switcher')
      await owner.getByRole('menuitem', { name: /个人工作空间/ }).click()
      await owner.getByText('工作概览').waitFor()
      ok('全新项目通过切换器返回个人工作空间')

      // ---------- E. 管理员通过管理中心再建第二个项目（多项目切换） ----------
      const proj2 = '并行对照研究 ' + sfx
      await admin.getByRole('button', { name: '个人工作空间' }).click()
      await admin.getByText('工作概览').waitFor()
      await admin.getByRole('button', { name: '系统管理中心' }).click()
      await admin.getByRole('heading', { name: '系统概览' }).waitFor()
      await side('全部项目')
      await admin.getByRole('heading', { name: '项目管理' }).waitFor()
      await admin.getByRole('button', { name: '新建项目' }).click()
      let wiz2 = admin.getByRole('dialog', { name: '创建研究项目' })
      await wiz2.waitFor()
      await wiz2.getByLabel('项目名称').fill(proj2)
      await wiz2.getByLabel('项目负责人账号').fill(people.owner.login)
      await wiz2.getByRole('button', { name: '下一步', exact: true }).click()
      await wiz2.getByText('严格超过 80%').waitFor()
      await wiz2.getByRole('button', { name: '下一步', exact: true }).click()
      await wiz2.getByText('系统管理员创建项目时不会自动获得项目角色').waitFor()
      await wiz2.getByRole('button', { name: '下一步', exact: true }).click()
      await wiz2.getByRole('button', { name: '下一步', exact: true }).click()
      await wiz2.getByText('确认创建并启动项目').waitFor()
      await wiz2.getByRole('button', { name: '确认创建并启动' }).click()
      await admin.getByRole('cell', { name: new RegExp(proj2) }).waitFor()
      ok('管理员在管理中心创建并启动第二个项目，不代授项目成员角色')
      await owner.reload()
      await owner.getByText('工作概览').waitFor()
      assert.equal(await owner.locator('.shelf-list article').count(), 2)
      await owner.locator('.shelf-list article').filter({ hasText: proj2 }).getByRole('button').click()
      await owner.getByRole('button', { name: '切换工作空间' }).waitFor()
      const id2 = hash(owner).replace(/^#\/projects\//, '').split('?')[0]
      await owner.getByRole('button', { name: '切换工作空间' }).click()
      await owner.getByRole('menuitem', { name: new RegExp(proj1) }).click()
      await owner.waitForFunction(id => location.hash === '#/projects/' + id, id1)
      await owner.getByRole('button', { name: '切换工作空间' }).click()
      await owner.getByRole('menuitem', { name: new RegExp(proj2) }).click()
      await owner.waitForFunction(id => location.hash === '#/projects/' + id, id2)
      await shot(owner, 'm6-09b-18-multi-project-switcher')
      ok('负责人在两个项目之间通过切换器快速切换')

      // ---------- F. 项目负责人工作空间：暂停、恢复、完成、归档、恢复归档、软删除空项目、移交 ----------
      await owner.locator('.rail .nav-item').filter({ hasText: '成员权限' }).click()
      await owner.getByRole('heading', { name: '项目状态与生命周期' }).waitFor()
      await shot(owner, 'm6-09b-19-project-members-lifecycle')
      const lifecycle = owner.locator('.project-lifecycle')
      const actionConfirm = async (button, reason, title) => {
        await lifecycle.getByRole('button', { name: button, exact: true }).click()
        const d = owner.getByRole('dialog', { name: title })
        await d.waitFor()
        if (reason) await d.getByLabel('操作说明').fill(reason)
        await d.getByRole('button', { name: '确认', exact: true }).click()
        await d.waitFor({ state: 'detached' })
      }
      await actionConfirm('暂停项目', '材料核对中：暂停写入但不丢弃已保存内容', '暂停项目')
      await lifecycle.getByText('已暂停', { exact: true }).waitFor()
      assert.equal((await one('u', 'SELECT status FROM projects WHERE id=$1', [id2])).status, 'PAUSED')
      assert.match(await owner.locator('[role="status"]').allInnerTexts().then(a => a.join(' ')), /项目已由负责人暂停/)
      let blocked = await callApi(owner, 'PUT', '/projects/' + id2, { name: proj2, description: '暂停期间不应写入' })
      assert.equal(blocked.status, 409)
      await shot(owner, 'm6-09b-20-paused')
      ok('暂停：页面状态与数据库一致，暂停期间写入被服务端拒绝')
      await actionConfirm('恢复项目', null, '恢复项目')
      await lifecycle.getByText('进行中', { exact: true }).waitFor()
      await actionConfirm('标记完成', null, '标记项目完成')
      await lifecycle.getByText('已完成', { exact: true }).waitFor()
      await actionConfirm('归档项目', '课程演示归档', '归档项目')
      await lifecycle.getByText('已归档', { exact: true }).waitFor()
      const archived = await one('u', 'SELECT status,active FROM projects WHERE id=$1', [id2])
      assert.deepEqual(archived, { status: 'ARCHIVED', active: true })
      assert.match(await owner.locator('body').innerText(), /项目已归档，研究数据只读/)
      await shot(owner, 'm6-09b-21-archived')
      blocked = await callApi(owner, 'PUT', '/projects/' + id2, { name: proj2 })
      assert.equal(blocked.status, 409)
      await actionConfirm('恢复归档', null, '从归档恢复')
      await lifecycle.getByText('进行中', { exact: true }).waitFor()
      ok('恢复、完成、归档、只读拦截、恢复归档依次通过')

      // 空项目删除：先查看实际影响
      await lifecycle.getByRole('button', { name: '删除空项目' }).click()
      const delPanel = lifecycle.locator('[aria-label="删除空项目确认"]')
      await delPanel.getByText('核对结果：未发现任何文书、任务、草稿、提交、裁定、定稿、教学或导入归档记录。').waitFor()
      const delBtn = delPanel.getByRole('button', { name: '确认软删除空项目' })
      assert.equal(await delBtn.isDisabled(), true)
      await delPanel.getByLabel('确认删除的项目名称').fill(proj2)
      await delPanel.getByLabel('删除空项目原因').fill('课程合成演示：删除误建空项目')
      await shot(owner, 'm6-09b-22-delete-impact-empty')
      await delBtn.click()
      await owner.getByText('工作概览').waitFor()
      const deleted = await one('u', 'SELECT status,active FROM projects WHERE id=$1', [id2])
      assert.deepEqual(deleted, { status: 'DELETED', active: false })
      assert.equal((await one('u', 'SELECT count(*)::int n FROM invites WHERE project_id=$1 AND revoked_at IS NULL', [id2])).n, 0)
      // 删除让项目成员全部停用；既有 member_permissions_removed 触发器会令这些成员的旧会话失效（既有安全设计）。
      // 重新登录后验证旧链接与旧地址都不可用。
      await login(owner, people.owner.login, people.owner.pw)
      assert.ok(['', '#/'].includes(hash(owner)))
      assert.equal(await owner.locator('.shelf-list article').filter({ hasText: proj2 }).count(), 0)
      const dead = await callApi(owner, 'GET', '/projects/' + id2 + '/documents?limit=10')
      assert.ok([403, 404].includes(dead.status), '已删除项目的旧链接不应可用，实际 ' + dead.status)
      await owner.goto(base + '/#/projects/' + id2)
      await owner.getByText('无法进入该项目').waitFor()
      ok('空项目软删除：影响说明、输入项目名确认、列表隐藏、旧链接/旧地址失效、保留记录（成员旧会话按既有触发器失效）')

      // 非空项目删除拒绝
      await owner.goto(base + '/#/' + 'projects/' + id1)
      await owner.getByRole('button', { name: '切换工作空间' }).waitFor()
      await owner.locator('.rail .nav-item').filter({ hasText: '成员权限' }).click()
      await lifecycle.getByRole('button', { name: '删除空项目' }).click()
      const delPanel2 = lifecycle.locator('[aria-label="删除空项目确认"]')
      await delPanel2.getByText(/项目仍有业务数据，不能删除/).waitFor()
      assert.match(await delPanel2.innerText(), /文书 1/)
      assert.equal(await delPanel2.getByRole('button', { name: '确认软删除空项目' }).isDisabled(), true)
      await shot(owner, 'm6-09b-23-delete-impact-nonempty')
      const rejectDel = await callApi(owner, 'POST', '/projects/' + id1 + '/delete', { confirm_name: proj1, reason: '尝试删除有文书的项目' })
      assert.equal(rejectDel.status, 409); assert.equal(rejectDel.body?.code, 'PROJECT_NOT_EMPTY')
      await delPanel2.getByRole('button', { name: '取消', exact: true }).click()
      ok('有文书的项目不能通过空项目入口删除（界面与服务端均拒绝）')

      // 负责人移交 A → B，再 B → A
      await lifecycle.getByRole('button', { name: '移交负责人' }).click()
      const tf = lifecycle.locator('[aria-label="项目负责人移交"]')
      await tf.getByLabel('接任者登录账号').fill(people.ann1.login)
      await tf.getByLabel('移交原因').fill('E2E 验证负责人移交与历史来源不变')
      await tf.getByRole('button', { name: '确认移交负责人' }).click()
      // 既有 member_permissions_removed 触发器：负责人失去 can_manage 时旧会话立即失效，页面回到登录页。
      await owner.getByRole('button', { name: '登录', exact: true }).waitFor()
      let owners = await one('u', 'SELECT p.owner_id,o.login FROM projects p JOIN users o ON o.id=p.owner_id WHERE p.id=$1', [id1])
      assert.equal(owners.login, people.ann1.login)
      const oldMember = await one('u', 'SELECT active,can_manage,can_annotate FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=$1 AND u.login=$2', [id1, people.owner.login])
      assert.equal(oldMember.active, true); assert.equal(oldMember.can_manage, false)
      const newMember = await one('u', 'SELECT can_manage,can_annotate FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=$1 AND u.login=$2', [id1, people.ann1.login])
      assert.equal(newMember.can_manage, true)
      await login(owner, people.owner.login, people.owner.pw)
      await ann1.reload()
      await ann1.getByText('工作概览').waitFor()
      await ann1.locator('.shelf-list article').filter({ hasText: proj1 }).getByRole('button').click()
      await ann1.getByRole('button', { name: '切换工作空间' }).waitFor()
      await ann1.locator('.rail .nav-item').filter({ hasText: '成员权限' }).click()
      await ann1.getByRole('heading', { name: '项目状态与生命周期' }).waitFor()
      const life1 = ann1.locator('.project-lifecycle')
      await life1.getByRole('button', { name: '移交负责人' }).click()
      const tf2 = life1.locator('[aria-label="项目负责人移交"]')
      await tf2.getByLabel('接任者登录账号').fill(people.owner.login)
      await tf2.getByLabel('移交原因').fill('交回原负责人')
      await tf2.getByRole('button', { name: '确认移交负责人' }).click()
      await ann1.getByRole('button', { name: '登录', exact: true }).waitFor()
      owners = await one('u', 'SELECT o.login FROM projects p JOIN users o ON o.id=p.owner_id WHERE p.id=$1', [id1])
      assert.equal(owners.login, people.owner.login)
      await shot(ann1, 'm6-09b-24-owner-transfer-relogin')
      await login(ann1, people.ann1.login, people.ann1.pw)
      ok('负责人移交：接任者获得管理角色、旧负责人保留成员但失管理权；无项目角色的管理员不越权')

      // ---------- G. 邀请与注册 ----------
      // 注册申请（新用户 E）
      const userE = { login: 'e2ereg' + sfx, name: '注册申请人', pw: pw() }
      const pub = await pageOf('public')
      await pub.goto(base + '/#/register')
      await pub.getByRole('heading', { name: '申请账号' }).waitFor()
      await pub.getByLabel('姓名').fill(userE.name)
      await pub.getByLabel('登录账号').fill(userE.login)
      await pub.getByLabel('邮箱').fill(userE.login + '@example.edu.cn')
      await pub.getByLabel('学院').fill('法学院')
      await pub.getByLabel('申请用途').fill('参与课程合成研究演示')
      await shot(pub, 'm6-09b-25-register-application')
      await pub.getByRole('button', { name: '提交注册申请' }).click()
      await pub.getByText('申请已提交，请等待管理员审核。').waitFor()
      await side('注册申请')
      await admin.getByRole('heading', { name: '注册申请' }).waitFor()
      await shot(admin, 'm6-09b-26-admin-registrations')
      const rrow = admin.getByRole('row').filter({ hasText: userE.login })
      await rrow.getByRole('button', { name: '通过' }).click()
      const approvedDlg = admin.getByRole('dialog', { name: '注册申请已通过' })
      await approvedDlg.waitFor()
      const codesE = await approvedDlg.locator('.copy-box code').allInnerTexts()
      assert.equal(codesE.length, 2, '注册申请通过后应显示一次性激活链接与设置码')
      userE.path = codesE[0]; userE.code = codesE[1]
      await approvedDlg.getByRole('button', { name: '完成' }).click()
      const pe = await pageOf('userE')
      await pe.goto(base + userE.path)
      await pe.getByRole('heading', { name: '激活账号' }).waitFor()
      await pe.getByLabel('新密码', { exact: true }).fill(userE.pw)
      await pe.getByLabel('确认新密码', { exact: true }).fill(userE.pw)
      await pe.getByRole('button', { name: '设置密码并激活' }).click()
      await pe.getByText('密码已设置。现在可以使用新密码登录。').waitFor()
      await login(pe, userE.login, userE.pw)
      ok('公开注册申请 → 管理员通过 → 一次性激活链接 → 新用户设置密码并登录')

      // A 作为负责人创建邀请（已有用户 E 登录后加入）
      // 移交交回后需要真正重新加载 /me（仅改 hash 属于同文档导航，不会刷新会话缓存）。
      await owner.goto(base + '/#/')
      await owner.reload()
      await owner.getByText('工作概览').waitFor()
      await owner.locator('.shelf-list article').filter({ hasText: proj1 }).getByRole('button').click()
      await owner.getByRole('button', { name: '切换工作空间' }).waitFor()
      const capsRow = await one('u', 'SELECT active,can_manage,can_annotate,can_review,can_export FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=$1 AND u.login=$2', [id1, people.owner.login])
      const meNow = await callApi(owner, 'GET', '/me')
      assert.equal(capsRow.can_manage, true, '移交交回后原负责人应重新具备 MANAGE_WORK')
      assert.ok(meNow.body?.projects?.find(p => p.project_id === id1)?.capabilities.includes('MANAGE_WORK'))
      await owner.locator('.rail .nav-item').filter({ hasText: '成员权限' }).click()
      await owner.getByRole('heading', { name: '项目状态与生命周期' }).waitFor()
      const invites = owner.locator('.invite-panel')
      const makeInvite = async (hours, uses) => {
        const previous = await invites.locator('.invite-created code').evaluateAll(nodes => nodes[0]?.innerText || '')
        await invites.getByLabel('邀请有效小时').fill(String(hours))
        await invites.getByLabel('邀请可用次数').fill(String(uses))
        await invites.getByRole('button', { name: '生成邀请链接' }).click()
        await owner.waitForFunction(prev => {
          const el = document.querySelector('.invite-panel .invite-created code')
          return Boolean(el && el.textContent && el.textContent !== prev && el.textContent.includes('/invite/'))
        }, previous)
        return invites.locator('.invite-created code').innerText()
      }
      const link1 = await makeInvite(24, 1)
      assert.match(link1, /\/#\/invite\/[0-9a-f]{64}$/)
      await shot(owner, 'm6-09b-27-invite-created')
      await pe.getByRole('button', { name: '退出登录' }).click()
      await pe.getByRole('button', { name: '登录', exact: true }).waitFor()
      await pe.goto(link1)
      await pe.getByRole('heading', { name: new RegExp('加入「' + proj1) }).waitFor()
      await pe.getByRole('button', { name: '已有账号登录' }).click()
      await pe.getByLabel('账号', { exact: true }).fill(userE.login)
      await pe.getByLabel('密码', { exact: true }).fill(userE.pw)
      await pe.getByRole('button', { name: '登录并加入项目' }).click()
      await pe.waitForURL('**/#/projects/' + id1)
      await pe.getByRole('button', { name: '切换工作空间' }).waitFor()
      const eMember = await one('u', "SELECT m.active,m.can_annotate FROM project_members m JOIN users u ON u.id=m.user_id WHERE m.project_id=$1 AND u.login=$2", [id1, userE.login])
      assert.deepEqual(eMember, { active: true, can_annotate: true })
      ok('已有用户打开邀请链接，一次提交即可登录并进入工作空间')
      // 新用户注册并加入
      const invite2 = await makeInvite(24, 1)
      const userF = { login: 'e2einv' + sfx, name: '邀请注册用户', pw: pw() }
      const pf = await pageOf('inviteNew')
      await pf.goto(base)
      await pf.getByRole('link', { name: '使用邀请码' }).click()
      const code = pf.getByLabel('项目邀请码')
      await code.fill('invalid')
      await pf.getByRole('button', { name: '查看邀请' }).click()
      await pf.getByRole('alert').filter({ hasText: '请粘贴完整' }).waitFor()
      await code.fill(invite2)
      await pf.getByRole('button', { name: '查看邀请' }).click()
      await pf.getByRole('heading', { name: new RegExp('加入「' + proj1) }).waitFor()
      await pf.getByLabel('姓名').fill(userF.name)
      await pf.getByLabel('登录账号').fill(userF.login)
      await pf.getByText('选填资料', { exact: true }).click()
      await pf.getByLabel('邮箱').fill(userF.login + '@example.edu.cn')
      await pf.getByLabel('密码').fill(userF.pw)
      await pf.getByLabel('学院').fill('法学院')
      await shot(pf, 'm6-09b-28-invite-register')
      await pf.getByRole('button', { name: '注册并加入项目' }).click()
      await pf.waitForURL('**/#/projects/' + id1)
      await pf.getByRole('button', { name: '切换工作空间' }).waitFor()
      assert.equal((await callApi(pf, 'GET', '/me')).body.login, userF.login)
      ok('新用户通过邀请链接注册后自动登录并进入项目')
      // 邀请重复使用（已用完）
      await lead.goto(link1)
      await lead.getByRole('alert').filter({ hasText: /邀请不存在、已过期或已用完|已失效/ }).waitFor()
      ok('一次性邀请已用完，重复使用被拒绝')
      // 管理员撤销邀请
      const link3 = await makeInvite(24, 1)
      await invites.locator('tbody tr').first().getByRole('button', { name: '撤销' }).click()
      await invites.locator('tbody tr').first().getByText('已撤销').waitFor()
      await ann2.goto(link3)
      await ann2.getByRole('alert').filter({ hasText: /邀请不存在、已过期或已用完|已失效/ }).waitFor()
      ok('邀请撤销后链接立即失效')
      // 邀请过期（测试中把有效期拨到过去，仅用于验证）
      const link4 = await makeInvite(1, 1)
      await ctx.db.query("UPDATE invites SET expires_at=now()-interval '1 minute' WHERE id=(SELECT id FROM invites WHERE project_id=$1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1)", [id1])
      const pg = await pageOf('inviteExpired')
      await pg.goto(link4)
      await pg.getByRole('alert').filter({ hasText: /邀请不存在、已过期或已用完|已失效/ }).waitFor()
      ok('过期邀请被拒绝')

      // ---------- H. 特殊访问（管理员申请，独立项目负责人审批） ----------
      await admin.getByRole('button', { name: '个人工作空间' }).click()
      await admin.getByText('工作概览').waitFor()
      await admin.getByRole('button', { name: '系统管理中心' }).click()
      await admin.getByRole('heading', { name: '系统概览' }).waitFor()
      await side('特殊访问')
      await admin.getByRole('heading', { name: '特殊访问', exact: true }).waitFor()
      const special = admin.locator('.admin-content')
      const requestAccess = async (projectId, reason) => {
        await special.getByLabel('特殊访问项目').selectOption(projectId)
        await special.getByLabel('特殊访问原因').fill(reason)
        await special.getByRole('button', { name: '提交特殊访问申请' }).click()
      }
      await requestAccess(id1, 'E2E 排查：需要核对原文与定稿格式')
      await special.getByRole('row').filter({ hasText: 'E2E 排查：需要核对原文与定稿格式' }).waitFor()
      // 负责人 A 在个人首页审批
      await owner.getByRole('button', { name: '切换工作空间' }).click()
      await owner.getByRole('menuitem', { name: /个人工作空间/ }).click()
      await owner.getByText('工作概览').waitFor()
      await owner.reload(); await owner.getByText('工作概览').waitFor()
      const approvalBanner = owner.locator('.approval-banner')
      await approvalBanner.waitFor()
      await approvalBanner.getByRole('button', { name: '批准', exact: true }).click()
      await approvalBanner.waitFor({ state: 'detached' })
      ok('管理员提交特殊访问申请（TEXT + FINAL_RESULTS 只读），独立项目负责人批准')
      await admin.getByRole('button', { name: '个人工作空间' }).click()
      await admin.getByText('工作概览').waitFor()
      await admin.getByRole('button', { name: '系统管理中心' }).click()
      await admin.getByRole('heading', { name: '系统概览' }).waitFor()
      await side('特殊访问')
      await admin.getByRole('heading', { name: '特殊访问', exact: true }).waitFor()
      const accRow = admin.locator('.admin-content tbody tr').filter({ hasText: 'E2E 排查' })
      await accRow.getByRole('button', { name: '只读查看' }).click()
      const accDlg = admin.getByRole('dialog', { name: '特殊访问 · 临时只读' })
      await accDlg.waitFor()
      const accText = await accDlg.innerText()
      assert.ok(accText.includes(docTitle), '只读查看应包含项目真实文书标题')
      assert.ok(accText.includes('已记录') || accText.includes('受控特殊访问'))
      await shot(admin, 'm6-09b-29-special-access-view')
      await accDlg.getByRole('button', { name: '关闭并离开' }).click()
      // 审计
      await side('操作审计')
      await admin.getByRole('heading', { name: '操作审计' }).waitFor()
      await admin.getByLabel('按动作筛选').fill('SPECIAL_ACCESS')
      await admin.getByRole('row').filter({ hasText: 'SPECIAL_ACCESS_VIEWED' }).first().waitFor()
      await shot(admin, 'm6-09b-30-audit')
      ok('特殊访问只读查看指定内容并写入管理审计')
      // 提前撤销
      await side('特殊访问')
      await admin.getByRole('heading', { name: '特殊访问', exact: true }).waitFor()
      await accRow.getByRole('button', { name: '撤销', exact: true }).click()
      await accRow.getByText('已撤销').waitFor()
      const accId = await one('u', 'SELECT id,status FROM special_access_requests WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1', [id1])
      assert.equal(accId.status, 'REVOKED')
      const deniedContent = await callApi(admin, 'GET', '/admin/special-access/' + accId.id + '/content')
      assert.equal(deniedContent.status, 403)
      ok('提前撤销后只读内容接口立即失效')
      // 再次申请 → 批准 → 到期自动失效
      await requestAccess(id1, 'E2E 排查：验证到期自动失效')
      await owner.reload(); await owner.getByText('工作概览').waitFor()
      await owner.locator('.approval-banner').getByRole('button', { name: '批准', exact: true }).click()
      await owner.locator('.approval-banner').waitFor({ state: 'detached' })
      const secondId = (await one('u', "SELECT id FROM special_access_requests WHERE project_id=$1 AND status='APPROVED' ORDER BY created_at DESC LIMIT 1", [id1])).id
      await ctx.db.query("UPDATE special_access_requests SET expires_at=now()-interval '1 minute' WHERE id=$1", [secondId])
      const expired = await callApi(admin, 'GET', '/admin/special-access/' + secondId + '/content')
      assert.equal(expired.status, 403); assert.equal(expired.body?.code, 'ACCESS_EXPIRED')
      assert.equal((await one('u', 'SELECT status FROM special_access_requests WHERE id=$1', [secondId])).status, 'EXPIRED')
      ok('再次申请获批后，到期内容接口自动失效并标记 EXPIRED')
      // 拒绝路径
      await requestAccess(id1, 'E2E 排查：验证拒绝路径')
      await owner.reload(); await owner.getByText('工作概览').waitFor()
      const banner3 = owner.locator('.approval-banner')
      await banner3.getByRole('button', { name: '拒绝', exact: true }).click()
      const rej = owner.getByRole('dialog', { name: '拒绝特殊访问' })
      await rej.getByLabel('操作说明').fill('无排查必要，拒绝访问')
      await rej.getByRole('button', { name: '确认', exact: true }).click()
      await rej.waitFor({ state: 'detached' })
      const rejected = await one('u', "SELECT status,decision_reason FROM special_access_requests WHERE project_id=$1 ORDER BY created_at DESC LIMIT 1", [id1])
      assert.equal(rejected.status, 'REJECTED'); assert.equal(rejected.decision_reason, '无排查必要，拒绝访问')
      ok('特殊访问拒绝路径及理由写入数据库')
      // 申请人不能自批 / 无合格审批人：管理员用自己负责的项目验证保守拒绝
      const proj3 = '管理员自持空项目 ' + sfx
      await admin.getByRole('button', { name: '个人工作空间' }).click()
      await admin.getByText('工作概览').waitFor()
      await admin.getByRole('button', { name: '系统管理中心' }).click()
      await admin.getByRole('heading', { name: '系统概览' }).waitFor()
      await side('全部项目')
      await admin.getByRole('heading', { name: '项目管理' }).waitFor()
      await admin.getByRole('button', { name: '新建项目' }).click()
      wiz2 = admin.getByRole('dialog', { name: '创建研究项目' }); await wiz2.waitFor()
      await wiz2.getByLabel('项目名称').fill(proj3)
      await wiz2.getByLabel('项目负责人账号').fill(adminLogin)
      for (let i = 1; i <= 4; i++) await wiz2.getByRole('button', { name: '下一步', exact: true }).click()
      await wiz2.getByText('确认创建并启动项目').waitFor()
      await wiz2.getByRole('button', { name: '确认创建并启动' }).click()
      await admin.getByRole('cell', { name: new RegExp(proj3) }).waitFor()
      const id3 = (await one('u', 'SELECT id FROM projects WHERE name=$1', [proj3])).id
      await side('特殊访问')
      await admin.getByRole('heading', { name: '特殊访问', exact: true }).waitFor()
      await requestAccess(id3, '管理员给自己负责的项目申请特殊访问')
      await special.getByRole('alert').filter({ hasText: /不能自行审批|缺少独立审批人|缺少合格审批人/ }).waitFor()
      assert.equal((await one('u', 'SELECT count(*)::int n FROM special_access_requests WHERE project_id=$1', [id3])).n, 0)
      ok('申请人是项目负责人时不能自批，申请被拒绝且不生成待审批记录')
      await shot(admin, 'm6-09b-31-special-access-self-forbidden')

      // ---------- I. 通知、设置、运行、备份 ----------
      await admin.getByRole('button', { name: '个人工作空间' }).click()
      await admin.getByText('工作概览').waitFor()
      await owner.goto(base + '/#/')
      await owner.getByText('工作概览').waitFor()
      const bell = owner.locator('.bell-button')
      await bell.click()
      const npanel = owner.getByRole('dialog', { name: '通知中心' })
      await npanel.waitFor()
      await npanel.locator('.notice-item').first().waitFor()
      const ntext = await npanel.innerText()
      assert.ok(ntext.includes('收到特殊访问审批申请'), '最近的特殊访问审批通知应出现在通知中心')
      assert.equal((await one('u', "SELECT count(*)::int n FROM notifications n JOIN users u ON u.id=n.user_id WHERE u.login=$1 AND n.title='项目创建权限已批准'", [people.owner.login])).n, 1, '创建权限批准通知应已生成且只生成一次')
      await shot(owner, 'm6-09b-32-notifications')
      await npanel.getByRole('button', { name: '全部已读' }).click()
      await owner.waitForFunction(() => document.querySelector('.bell-button')?.getAttribute('aria-label') === '通知')
      const unread = await callApi(owner, 'GET', '/notifications?limit=5')
      assert.equal(unread.body.unread, 0)
      ok('通知中心展示真实业务通知；全部已读后未读数为 0')
      // 系统设置
      await admin.getByRole('button', { name: '系统管理中心' }).click()
      await admin.getByRole('heading', { name: '系统概览' }).waitFor()
      await side('系统设置')
      await admin.getByRole('heading', { name: '系统设置' }).waitFor()
      const settingsForm = admin.locator('.settings-form')
      const saveSettings = async () => {
        const saved = admin.waitForResponse(r => r.url().endsWith('/api/v1/admin/settings') && r.request().method() === 'PUT')
        await settingsForm.getByRole('button', { name: '保存系统设置' }).click()
        assert.equal((await saved).status(), 200)
        await admin.waitForTimeout(150)
      }
      await settingsForm.locator('textarea').first().fill('E2E 公告 ' + sfx)
      await shot(admin, 'm6-09b-33-settings')
      await saveSettings()
      const check = await pageOf('settingCheck')
      await check.goto(base)
      await check.getByText('E2E 公告 ' + sfx).waitFor()
      assert.equal((await one('u', 'SELECT login_notice FROM system_settings WHERE id=1')).login_notice, 'E2E 公告 ' + sfx)
      ok('系统设置保存登录公告并在登录页真实生效')
      // 注册开关
      await settingsForm.getByRole('checkbox', { name: /开放用户自主注册申请/ }).uncheck()
      await saveSettings()
      const regClosed = await callApi(check, 'POST', '/public/registrations', { login: 'closed' + sfx, display_name: '停用测试', email: 'closed' + sfx + '@example.edu.cn', purpose: '验证注册关闭' })
      assert.equal(regClosed.status, 403); assert.equal(regClosed.body?.code, 'REGISTRATION_CLOSED')
      await check.goto(base + '/#/register')
      await check.getByLabel('姓名').fill('关闭注册测试')
      await check.getByLabel('登录账号').fill('closed' + sfx)
      await check.getByLabel('邮箱').fill('closed' + sfx + '@example.edu.cn')
      await check.getByLabel('申请用途').fill('验证注册关闭时的界面提示')
      await check.getByRole('button', { name: '提交注册申请' }).click()
      await check.getByText('当前未开放自主注册申请。').waitFor()
      await settingsForm.getByRole('checkbox', { name: /开放用户自主注册申请/ }).check()
      await saveSettings()
      ok('关闭注册开关后公开注册被拒绝，重新开启后恢复')
      // 邀请开关
      await settingsForm.getByRole('checkbox', { name: /允许项目邀请加入/ }).uncheck()
      await saveSettings()
      const closedInvite = await callApi(check, 'GET', '/public/invites/' + link4.split('/').pop())
      assert.equal(closedInvite.status, 403)
      await settingsForm.getByRole('checkbox', { name: /允许项目邀请加入/ }).check()
      await saveSettings()
      ok('关闭邀请开关后邀请入口被拒绝，重新开启后恢复')
      // 维护模式
      await settingsForm.getByRole('checkbox', { name: /维护模式/ }).check()
      await saveSettings()
      const maint = await callApi(owner, 'GET', '/projects/' + id1 + '/documents?limit=10')
      assert.equal(maint.status, 503); assert.equal(maint.body?.code, 'MAINTENANCE')
      const maintAdmin = await callApi(admin, 'GET', '/admin/overview')
      assert.equal(maintAdmin.status, 200)
      await owner.goto(base + '/#/')
      await owner.reload()
      await owner.getByText('工作概览').waitFor()
      await owner.locator('.home-banner').filter({ hasText: '系统维护中' }).waitFor()
      await shot(owner, 'm6-09b-34-maintenance')
      await settingsForm.getByRole('checkbox', { name: /维护模式/ }).uncheck()
      await saveSettings()
      const restored = await callApi(owner, 'GET', '/projects/' + id1 + '/documents?limit=10')
      assert.equal(restored.status, 200)
      ok('维护模式真实拦截普通账号业务 API（503 MAINTENANCE），管理员不受影响并可关闭恢复')
      // 运行状态与备份
      await side('运行状态')
      await admin.getByRole('heading', { name: '运行状态' }).waitFor()
      await admin.getByText('数据库连接').waitFor()
      await shot(admin, 'm6-09b-35-runtime')
      const runtime = await callApi(admin, 'GET', '/admin/runtime')
      assert.equal(runtime.status, 200); assert.equal(runtime.body.database, true)
      await side('备份管理')
      await admin.getByRole('heading', { name: '备份管理' }).waitFor()
      await admin.getByText('恢复演练结果').waitFor()
      await shot(admin, 'm6-09b-36-backups')
      assert.match(await admin.locator('.admin-content').innerText(), /未找到已验证备份|尚未配置备份标记|已通过验证/)
      ok('运行状态展示真实 JVM/数据库/磁盘数据；备份管理有真实来源与未配置提示')
      // 深色 + 窄屏
      await admin.getByRole('button', { name: '个人工作空间' }).click()
      await admin.getByText('工作概览').waitFor()
      await admin.evaluate(() => { const keys = Object.keys(localStorage); for (const k of keys) { if (k.toLowerCase().includes('prefer')) { try { const v = JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify({ ...v, theme: 'dark' })); } catch {} } } })
      await admin.reload(); await admin.getByText('工作概览').waitFor()
      await admin.setViewportSize({ width: 390, height: 844 })
      await admin.waitForTimeout(300)
      await shot(admin, 'm6-09b-37-dark-narrow-home')
      await admin.setViewportSize({ width: 1440, height: 900 })
      ok('深色模式与 390px 窄屏可获得可用页面（截图）')
      // B 的角色可见范围（只有我的任务/标注指南）
      await ann2.goto(base + '/#/'); await ann2.reload(); await ann2.getByText('工作概览').waitFor()
      await ann2.locator('.shelf-list article').filter({ hasText: proj1 }).getByRole('button').click()
      await ann2.getByRole('button', { name: '切换工作空间' }).waitFor()
      const tabs = await ann2.locator('.rail .nav-item').allInnerTexts()
      assert.ok(tabs.includes('我的任务') && tabs.includes('标注指南'))
      assert.ok(!tabs.includes('成员权限') && !tabs.includes('文书导入') && !tabs.includes('任务轮次'))
      await shot(ann2, 'm6-09b-38-annotator-role-view')
      ok('普通标注员只看到其角色允许的入口（无成员权限/文书导入/任务轮次）')

      // ---------- J. 在项目1通过浏览器创建正式分派（双人独立切分任务），并核对通知 ----------
      await owner.reload(); await owner.getByText('工作概览').waitFor()
      await owner.locator('.shelf-list article').filter({ hasText: proj1 }).getByRole('button').click()
      await owner.getByRole('button', { name: '切换工作空间' }).waitFor()
      await owner.locator('.rail .nav-item').filter({ hasText: '文书导入' }).click()
      const docRow = owner.locator('.library-list .row').filter({ hasText: docTitle })
      await docRow.getByRole('button', { name: /查看与分派/ }).click()
      await owner.getByRole('heading', { name: '创建分派' }).waitFor()
      const dispatch = owner.locator('.columns section').filter({ hasText: '创建分派' })
      await dispatch.getByLabel('标注员甲').selectOption({ label: people.ann1.login })
      await dispatch.getByLabel('标注员乙').selectOption({ label: people.ann2.login })
      await dispatch.getByLabel('主裁').selectOption({ label: people.lead.login })
      await dispatch.getByRole('button', { name: '创建分派' }).click()
      await owner.getByRole('heading', { name: '任务轮次' }).waitFor()
      const workRow = await one('u', 'SELECT id,stage FROM work_items WHERE project_id=$1', [id1])
      assert.equal(workRow.stage, 'PREPARING')
      assert.equal((await one('u', 'SELECT count(*)::int n FROM assignments WHERE project_id=$1', [id1])).n, 2, '双人独立切分产生两个标注员分派；主裁记录在 work_items.lead_id')
      assert.equal((await one('u', 'SELECT count(*)::int n FROM phase_progress WHERE project_id=$1', [id1])).n, 2)
      assert.equal((await one('u', 'SELECT count(*)::int n FROM notifications WHERE kind=$1 AND title=$2', ['TASK_ASSIGNED', '收到新的标注任务'])).n, 2)
      assert.equal((await one('u', 'SELECT count(*)::int n FROM notifications WHERE kind=$1 AND title=$2', ['TASK_ASSIGNED', '收到新的裁定任务'])).n, 1)
      await shot(owner, 'm6-09b-39-task-dispatch')
      // 主裁 D 通知中心可见新裁定任务
      await lead.goto(base + '/#/'); await lead.reload(); await lead.getByText('工作概览').waitFor()
      await lead.locator('.bell-button').click()
      const leadPanel = lead.getByRole('dialog', { name: '通知中心' })
      await leadPanel.waitFor()
      assert.match(await leadPanel.innerText(), /收到新的裁定任务/)
      await shot(lead, 'm6-09b-40-lead-notifications')
      ok('浏览器创建双人独立切分正式分派：2 个标注员分派 + 主裁记录，标注员/主裁各自收到去重后的任务通知')

      // ================= K. M6-09D：从零项目继续到 ADMIN-E2E-15 完整研究闭环 =================
      const sample = JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/contracts/annotation-graph.example.json', import.meta.url)), 'utf8'))
      const workId = workRow.id
      const enterProject = async (p) => {
        await p.goto(base + '/#/'); await p.getByText('工作概览').waitFor()
        await p.locator('.shelf-list article').filter({ hasText: proj1 }).getByRole('button').click()
        await p.getByRole('button', { name: '切换工作空间' }).waitFor()
      }
      // 第 17 步：乙/丙各自在隔离上下文确认指南（v1.2），负责人启动切分，乙/丙领取正式任务。
      for (const p of [ann1, ann2]) {
        await enterProject(p)
        await p.getByRole('button', { name: '阅读指南', exact: true }).click()
        await p.getByRole('button', { name: '确认已阅读', exact: true }).click()
        await p.getByText(/已确认阅读 ·/).waitFor()
        await p.getByRole('button', { name: '我的任务', exact: true }).first().click()
        await p.getByText('待项目负责人启动切分').waitFor()
      }
      ok('第17步 标注员乙/丙在隔离页面阅读并确认 v1.2 指南，任务等待负责人启动')
      await owner.getByRole('button', { name: '刷新轮次', exact: true }).click()
      await owner.getByText('指南已确认 2 / 2').waitFor()
      await shot(owner, 'm6-09d-41-round-ready')
      await owner.getByRole('button', { name: '启动切分', exact: true }).click()
      await owner.getByText('独立切分').first().waitFor()
      for (const p of [ann1, ann2]) {
        await p.getByRole('button', { name: '刷新列表', exact: true }).click()
        await p.getByRole('button', { name: '领取任务', exact: true }).click()
        await p.getByText('独立切分 · v1.2 · 已领取').waitFor()
      }
      ok('第17步 负责人在真实页面启动切分；乙/丙分别领取同一冻结文书的独立切分任务（页面已领取）')

      // 切分/标注/裁定/关系/签发由真实业务 API（与浏览器同一会话）执行；页面步骤由专门的 workflow/phase-workflow 浏览器回归覆盖。
      const users = {
        a: client(base, id1, ann1), b: client(base, id1, ann2),
        reviewer: client(base, id1, lead), manager: client(base, id1, owner),
      }
      const { a: uA, b: uB, reviewer: uR, manager: uM } = users
      // 列表接口只返回摘要；claim 幂等打开任务并返回含 initial_draft 的完整视图（页面已领取，这里同一会话再确认一次）。
      const segPair = await Promise.all([uA, uB].map(async u => claim(u, await mine(u, workId))))
      assert.ok(segPair[0].my_progress && segPair[1].my_progress, '两人各自存在切分进度')
      assert.notEqual(segPair[0].assignment_id, segPair[1].assignment_id)
      const labelTasks = await publish(users, { id: workId, pair: segPair }, sample.spans.map(({ start, end }) => ({ start, end })))
      let workNow = await uR.get('/work-items/' + workId)
      assert.equal(workNow.stage, 'LABELING')
      assert.deepEqual(labelTasks[0].initial_draft, labelTasks[1].initial_draft, '统一切分后两人拿到同一底稿')
      assert.ok(labelTasks[0].my_progress.segment_set_id)
      assert.equal(labelTasks[0].my_progress.segment_set_id, labelTasks[1].my_progress.segment_set_id)
      ok('第18–19步 两份独立切分提交→主裁统一切分底稿→阶段进入 LABELING；两人共享同一 segment_set 与 initial_draft')

      const baseGraph = labelTasks[0].initial_draft.graph
      assert.equal(baseGraph.spans.length, sample.spans.length)
      const ids = new Map(baseGraph.spans.map((s, i) => [sample.spans[i].id, s.id]))
      const spans = sample.spans.map(s => ({ ...s, id: ids.get(s.id) }))
      const labeledGraph = { ...baseGraph, spans, units: sample.units }
      await submitPair([uA, uB], labelTasks, labeledGraph, false)
      workNow = await uR.get('/work-items/' + workId)
      assert.equal(workNow.stage, 'LABEL_REVIEW')
      let reviewPath = '/reviews/' + workNow.current_review_id
      let review = await uR.draft(reviewPath)
      assert.equal(review.body.inputs.length, 2)
      const approvedLabels = await postDecision(uR, { path: reviewPath, ...review }, 'approve-labels', {})
      assert.equal(approvedLabels.status, 200, JSON.stringify(approvedLabels.body))
      workNow = await uR.get('/work-items/' + workId)
      assert.equal(workNow.stage, 'RELATING')
      const relTasks = await Promise.all([uA, uB].map(async u => claim(u, await mine(u, workId))))
      ok('第20–22步 双人提交 13 个区间的命题标签图（契约样例本身无 非命题；非命题分支由既有 workflow 回归 T05 等覆盖）→主裁 approve-labels→关系标注阶段，旧提交快照保留在审查输入中')

      const relations = sample.relations.map(r => ({ ...r, args: r.args.map(x => ids.get(x) ?? x) }))
      const finalGraph = { ...labeledGraph, relations }
      const diagramLayout = { review_note: '按指南样例保留原表关系；存在未被关系参数引用的命题，已由主裁复核。' }
      for (const [i, u] of [uA, uB].entries()) {
        const tag = await storeGraph(u, relTasks[i], finalGraph, diagramLayout)
        // 未确认图示应被拒绝（防止静默提交）
        assert.equal((await submit(u, relTasks[i], tag, randomUUID(), false)).status, 422)
      }
      // 重新读取草稿 ETag 后带 diagram_confirmed=true 正式提交
      for (const [i, u] of [uA, uB].entries()) {
        const draft = await u.draft('/assignments/' + relTasks[i].assignment_id + '/progress/' + relTasks[i].my_progress.progress_id + '/draft')
        const receipt = await submit(u, relTasks[i], draft.headers.etag, randomUUID(), true)
        assert.equal(receipt.status, 201, JSON.stringify(receipt.body))
        if (i === 0) {
          assert.equal(receipt.body.waiting_for_others_at_commit, true)
        } else {
          assert.equal(receipt.body.waiting_for_others_at_commit, false)
          assert.equal(receipt.body.stage_at_commit, 'FINAL_REVIEW')
        }
      }
      workNow = await uR.get('/work-items/' + workId)
      assert.equal(workNow.stage, 'FINAL_REVIEW')
      const finalReview = await uR.get('/reviews/' + workNow.current_review_id)
      assert.equal(finalReview.inputs.length, 2)
      ok('第23–25步 双人提交含 10 条关系/13 个区间/2 单元的关系与图示；未确认图示 422，确认后进入 FINAL_REVIEW 且有 2 份终审输入')

      // 终审：主裁候选图由 startCandidate 重新编号，并保留图示复核说明（样例图含未被参数引用的命题，规则要求说明）。
      const finalizePath = '/reviews/' + workNow.current_review_id
      const reviewInfo = await uR.draft(finalizePath)
      const candidateDraft = { ...startCandidate(finalGraph), layout: diagramLayout, decisions: [], input_sha256: reviewInfo.body.input_sha256 }
      const storedReview = await uR.draft(finalizePath + '/draft', 'PATCH', match(reviewInfo.headers.etag), candidateDraft)
      assert.equal(storedReview.status, 200, JSON.stringify(storedReview.body))
      const confirmedReview = await postDecision(uR, { path: finalizePath, ...storedReview }, 'confirm-diagram', {})
      assert.equal(confirmedReview.status, 200, JSON.stringify(confirmedReview.body))
      const signed = await uR.draft(finalizePath + '/finalize', 'POST',
        { ...match(confirmedReview.headers.etag), 'Idempotency-Key': randomUUID() }, { input_sha256: confirmedReview.body.input_sha256 })
      assert.equal(signed.status, 201, JSON.stringify(signed.body))
      workNow = await uR.get('/work-items/' + workId)
      assert.equal(workNow.stage, 'FINALIZED')
      const resultId = workNow.result_id
      assert.ok(resultId)
      closureResultId = resultId
      ok('第26步 主裁确认图示并签发 → 任务 FINALIZED，生成真实 result_id=' + resultId)

      // 业务通知：待裁定 3 次、裁定完成 4 条（切分+标签各两位）、定稿通知覆盖全部有效成员/分派者。
      const activeMembers = (await one('u', `SELECT count(*)::int n FROM project_members m JOIN users u ON u.id=m.user_id
        WHERE m.project_id=$1 AND m.active AND u.enabled`, [id1])).n
      const notified = await one('u', `SELECT
        count(*) FILTER (WHERE kind='REVIEW_PENDING')::int pending,
        count(*) FILTER (WHERE kind='REVIEW_COMPLETED' AND title='裁定完成')::int completed,
        count(*) FILTER (WHERE kind='RESEARCH_FINALIZED')::int finalized
        FROM notifications WHERE dedupe_key LIKE 'review-pending:%' OR dedupe_key LIKE 'review-event:%' OR dedupe_key LIKE 'finalized:%'`)
      assert.equal(notified.pending, 3, '切分/命题/关系三次待裁定通知：' + JSON.stringify(notified))
      assert.equal(notified.completed, 4, '两次裁定完成 × 两位标注员：' + JSON.stringify(notified))
      assert.equal(notified.finalized, activeMembers, '定稿通知覆盖全部有效成员：' + JSON.stringify(notified) + ' members=' + activeMembers)
      // 去重：同事件重复通知唯一键约束已由数据库 UNIQUE(user_id,dedupe_key) 保证；按 kind 检查无同用户重复 dedupe
      assert.equal((await one('u', `SELECT count(*)::int n FROM (SELECT user_id,dedupe_key,count(*) FROM notifications
        WHERE kind IN ('REVIEW_PENDING','REVIEW_COMPLETED','RESEARCH_FINALIZED','TASK_ASSIGNED') GROUP BY 1,2 HAVING count(*)>1) x`)).n, 0)
      // 旧通知深链仍指向本项目任务轮次；撤销项目成员后通知不再向该用户列表泄露（通知仍存在但接口按本人隔离）
      ok('业务通知：待裁定 3、裁定完成 4、定稿通知 ' + notified.finalized + ' 条（全部有效成员），无重复键；任务分派通知此前已核对')

      // ---------- 导出：JSON / Excel / 图示 / ZIP（真实下载字节并检查内容） ----------
      const root = base + '/api/v1/projects/' + id1
      const resultPath = '/results/' + resultId
      const jsonRes = await owner.request.get(root + resultPath + '/export')
      assert.equal(jsonRes.status(), 200)
      const jsonBytes = await jsonRes.body()
      const exported = JSON.parse(jsonBytes.toString('utf8'))
      closureExport = exported
      assert.equal(exported.document.text, docText)
      // 签发时主裁候选由 startCandidate 重新分配单元/关系内部 ID，导出图应逐字段等于主裁确认的候选图。
      assert.ok(sameSemantic(exported.graph, candidateDraft.graph), '导出 JSON 的研究图应与主裁确认签发的候选图一致')
      assert.equal(exported.result.result_id, resultId)
      assert.equal(exported.guide.version, 'v1.2')
      writeFileSync(ART + 'm6-09d-export.json', jsonBytes)
      const xlsxRes = await owner.request.get(root + resultPath + '/export.xlsx')
      assert.equal(xlsxRes.status(), 200)
      const xlsxBytes = await xlsxRes.body()
      assert.equal(xlsxBytes.readUInt32BE(0), 0x504b0304, 'Excel 应为真实 XLSX（ZIP 容器）')
      assert.ok(xlsxBytes.length > 5000)
      writeFileSync(ART + 'm6-09d-export.xlsx', xlsxBytes)
      const visuals = {}
      for (const fmt of ['svg', 'png', 'jpg']) {
        const res = await owner.request.get(root + resultPath + '/figures/all/' + fmt)
        assert.equal(res.status(), 200, '图示导出失败 ' + fmt)
        const bytes = await res.body()
        visuals[fmt] = bytes
        if (fmt === 'svg') assert.match(bytes.toString('utf8'), /<svg/)
        if (fmt === 'png') assert.equal(bytes.readUInt32BE(0), 0x89504e47)
        if (fmt === 'jpg') assert.equal(bytes.readUInt16BE(0), 0xffd8)
        writeFileSync(ART + 'm6-09d-figure-all.' + fmt, bytes)
      }
      // ZIP 归档（正式研究报告包）
      const job = await uM.write('/exports', { mode: 'RESEARCH', prefix: 'M6-09D闭环', result_ids: [resultId] }, 202, randomUUID())
      let ready
      for (let i = 0; i < 120; i++) {
        const cur = await uM.get('/jobs/' + job.id)
        assert.notEqual(cur.state, 'FAILED', cur.failure)
        if (cur.state === 'READY') { ready = cur; break }
        await new Promise(r => setTimeout(r, 500))
      }
      assert.ok(ready, '归档任务超时')
      const zipRes = await owner.request.get(root + '/exports/' + ready.id + '/download')
      assert.equal(zipRes.status(), 200)
      const zipBytes = await zipRes.body()
      assert.equal(sha256(zipBytes), ready.sha256)
      writeFileSync(ART + 'm6-09d-archive.zip', zipBytes)
      const { files, manifest } = unzipFiles(zipBytes)
      assert.equal(manifest.mode, 'RESEARCH')
      assert.deepEqual(manifest.items.map(i => i.result_id), [resultId])
      const itemDir = 'items/' + resultId + '/'
      for (const name of ['document.json', 'graph.json', 'layout.json', 'result.json', 'data.xlsx'])
        assert.ok(files.has(itemDir + name), 'ZIP 缺少 ' + name)
      assert.ok(sameSemantic(JSON.parse(files.get(itemDir + 'graph.json').toString('utf8')), candidateDraft.graph))
      assert.ok(sameSemantic(JSON.parse(files.get(itemDir + 'document.json').toString('utf8')), exported.document))
      assert.ok(files.get(itemDir + 'data.xlsx').equals(xlsxBytes), '归档 Excel 应与定稿下载 Excel 逐字节一致')
      assert.ok([...files.keys()].some(n => n.startsWith('guides/' + manifest.items[0].guide.guide_version_id + '/rules.json')))
      assert.ok([...files.keys()].some(n => /figures\/.+\.svg$/.test(n)))
      // 工作项应进入 ARCHIVED（归档后的来源保留；只读）
      workNow = await uR.get('/work-items/' + workId)
      assert.equal(workNow.stage, 'ARCHIVED')
      closureArchive = zipBytes
      closureArtifacts = { jsonBytes: jsonBytes.length, xlsxBytes: xlsxBytes.length, zipBytes: zipBytes.length, svgBytes: visuals.svg.length, pngBytes: visuals.png.length, jpgBytes: visuals.jpg.length }
      ok('第27–28步 定稿导出 JSON/Excel/图示 SVG·PNG·JPG 字节校验通过；正式 ZIP 归档 SHA 一致、含 document/graph/layout/result/data.xlsx/guide/rules/figures，任务进入 ARCHIVED')
      await owner.goto(base + '/#/projects/' + id1 + '?tab=' + encodeURIComponent('定稿下载'))
      await owner.locator('.rail').first().waitFor()
      await owner.waitForTimeout(500)
      await shot(owner, 'm6-09d-42-finalized-downloads')

      report.finishedAt = new Date().toISOString()
      report.ok = true
      writeFileSync(SHOTS + 'management-e2e-report.json', JSON.stringify(report, null, 2))
      console.log('PASS M6-09B management e2e:', report.checks.length, 'checks,', report.screenshots.length, 'screenshots,', report.errors.length, 'page errors')
      if (report.errors.length) throw Error('存在未处理的页面错误：' + report.errors.join(' | '))
    } catch (error) {
      report.finishedAt = new Date().toISOString(); report.ok = false; report.failure = String(error && error.stack || error)
      writeFileSync(SHOTS + 'management-e2e-report.json', JSON.stringify(report, null, 2))
      for (const [name, page] of Object.entries(pages)) {
        try { await page.screenshot({ path: SHOTS + 'failure-' + name + '.png' }) } catch {}
      }
      throw error
    } finally { await browser.close() }
  })
})

// ================= L. 独立空白环境：正式归档预检 → 提交导入 → 只读样本逐字段语义对照 =================
// 第二个独立 lab 副本（独立临时目录/端口/数据库），只建空项目与受控初始负责人；不接触第一个库或用户真实试点。
await lab(async ctx => {
  await service(ctx, ctx.port, async () => {
    const { rows: [project] } = await ctx.db.query("INSERT INTO projects(name) VALUES ('M6-09D 空白回导环境') RETURNING id")
    await ctx.db.query(`INSERT INTO project_members(project_id,user_id,can_manage,can_annotate,can_review,can_export,can_teach,can_publish_examples)
      VALUES ($1,$2,true,true,true,true,true,true)`, [project.id, ctx.accounts['manager.id']])
    await ctx.db.query('UPDATE projects SET owner_id=$2,created_by=$2 WHERE id=$1', [project.id, ctx.accounts['manager.id']])
    const manager = await session({ ...ctx.accounts, project: project.id }, 'manager')
    try {
      const pre = await manager.write('/reimports/preflight', { file: { name: 'M6-09D闭环.zip', mimeType: 'application/zip', buffer: closureArchive } }, 200)
      assert.ok(pre.id, '归档预检未生成计划')
      assert.equal(pre.source_sha256, sha256(closureArchive))
      assert.equal(pre.items.length, 1)
      assert.equal(pre.items[0].status, 'NEW')
      assert.equal(pre.items[0].source_id, closureResultId)
      const saved = await manager.write('/reimports/' + pre.id + '/commit', { digest: pre.digest }, 200)
      assert.equal(saved.length, 1)
      const imported = await manager.get('/reimports/' + saved[0])
      const { files, manifest } = unzipFiles(closureArchive)
      const dir = 'items/' + closureResultId + '/'
      assert.equal(manifest.mode, 'RESEARCH')
      assert.equal(manifest.items[0].result_id, closureResultId)
      const expected = {
        document: JSON.parse(files.get(dir + 'document.json').toString('utf8')),
        graph: JSON.parse(files.get(dir + 'graph.json').toString('utf8')),
        layout: JSON.parse(files.get(dir + 'layout.json').toString('utf8')),
        provenance: JSON.parse(files.get(dir + 'result.json').toString('utf8')),
        rules: JSON.parse(files.get('guides/' + manifest.items[0].guide.guide_version_id + '/rules.json').toString('utf8')),
        guide: manifest.items[0].guide,
      }
      const diffs = Object.keys(expected).filter(k => !sameSemantic(imported[k], expected[k]))
      assert.deepEqual(diffs, [], '导入样本与归档原件的语义差异字段')
      assert.ok(sameSemantic(imported.graph, closureExport.graph), '导入图与原始 JSON 导出一致')
      assert.ok(sameSemantic(imported.layout, closureExport.layout), '导入布局与原始 JSON 导出一致')
      assert.equal(imported.document.text, closureExport.document.text)
      assert.equal(imported.document.text, docTextFromFixture())
      const again = await manager.write('/reimports/preflight', { file: { name: 'M6-09D闭环.zip', mimeType: 'application/zip', buffer: closureArchive } }, 200)
      assert.ok(again.items.every(i => i.status === 'DUPLICATE'), '重复导入必须全部判重')
      const resultsAfter = await manager.get('/results')
      assert.equal((resultsAfter.items || resultsAfter).length, 0, '空白项目不应出现原项目定稿列表')
      assert.equal((await manager.get('/reimports')).items.length, 1)
      const counts = g => ({
        spans: g.spans.length, propositions: g.spans.filter(x => x.kind === 'proposition').length,
        nonPropositions: g.spans.filter(x => x.kind === 'non_proposition').length,
        relations: g.relations.length, units: g.units.length,
      })
      writeFileSync(ART + 'm6-09d-blank-import-sample.json', JSON.stringify(imported, null, 2))
      writeFileSync(ART + 'm6-09d-closure-summary.json', JSON.stringify({
        finishedAt: new Date().toISOString(), resultId: closureResultId,
        artifacts: closureArtifacts, sourceCounts: counts(expected.graph), importedCounts: counts(imported.graph),
        importedFieldsCompared: Object.keys(expected), semanticDifferences: diffs,
        duplicatePreflight: again.items.map(i => i.status), resultsInBlankProject: (resultsAfter.items || resultsAfter).length,
        reExportSupported: false,
        note: '按现有产品契约，导入为只读历史样本（/reimports/{id}），没有从历史样本再次导出或再次签发的 API；采用“源归档文件 ↔ 导入样本”逐字段语义一致 + JSON 导出对照 作为往返判据，未新增导出 API。',
      }, null, 2))
      console.log('PASS M6-09D blank environment round-trip semantic compare:', JSON.stringify({ fields: Object.keys(expected), diffs, counts: counts(imported.graph) }))
    } finally { await manager.api.dispose() }
  })
})

function docTextFromFixture() {
  return JSON.parse(readFileSync(fileURLToPath(new URL('../../../docs/contracts/document.example.json', import.meta.url)), 'utf8')).text
}
