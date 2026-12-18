import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { request } from 'playwright-core'
import { lab } from './lab.mjs'
import { service } from './service.mjs'
import { manage } from '../account.mjs'
import { migrate } from '../release.mjs'

// M6-08：在 lab() 的 annotation_rehearsal 副本实际运行现有 account.mjs 运维能力。
await lab(async ctx => {
  const cfg = { LAS_JDBC: 'jdbc:postgresql://127.0.0.1:' + ctx.port + '/annotation_rehearsal', LAS_OWNER_PASSWORD: ctx.secrets.owner }
  // M6-09D：种子副本为 V23，account.mjs 直接使用新列（system_role 等），先走正式 Flyway 迁移链到当前版本。
  migrate(cfg)
  const base = 'https://127.0.0.1:18495'
  const checks = []
  const codeA = await manage(cfg, 'create', 'lead08check', 'M6-08 独立研究项目')
  assert(/^[0-9a-f]{64}$/.test(codeA)); checks.push('create+project+first-manager')
  const { rows: beforeDup } = await ctx.db.query("SELECT count(*)::int n FROM projects WHERE name='M6-08 独立研究项目'")
  assert.equal(beforeDup[0].n, 1)
  await assert.rejects(manage(cfg, 'create', 'lead08check', '不应重复创建的项目'))
  const { rows: afterDup } = await ctx.db.query("SELECT count(*)::int n FROM projects WHERE name='不应重复创建的项目'")
  assert.equal(afterDup[0].n, 0); checks.push('duplicate-rejected-no-side-effect')
  const codeM = await manage(cfg, 'create', 'member08check')
  assert(/^[0-9a-f]{64}$/.test(codeM)); checks.push('create-ordinary-user')
  await assert.rejects(manage(cfg, 'create', 'Bad Login', 'x'))
  await assert.rejects(manage(cfg, 'reset', 'lead08check', 'x'))
  await assert.rejects(manage(cfg, 'reset', 'missing08'))
  checks.push('invalid-args-rejected')
  const codeR = await manage(cfg, 'reset', 'member08check')
  assert(/^[0-9a-f]{64}$/.test(codeR) && codeR !== codeM); checks.push('reset-issues-new-one-time-code')

  let lead, member
  await service(ctx, ctx.port, async () => {
    const api = await request.newContext({ ignoreHTTPSErrors: true, baseURL: base })
    const csrf = async () => (await (await api.get('/api/v1/auth/csrf')).json()).token
    const activate = async (login, code, password) => {
      const res = await api.post('/api/v1/auth/password', { headers: { 'X-CSRF-Token': await csrf() }, data: { login, code, password } })
      assert.equal(res.status(), 204, '设置密码失败 ' + login + ' ' + res.status())
    }
    const login = async (login, password) => {
      await api.get('/api/v1/auth/csrf')
      const res = await api.post('/api/v1/auth/login', { headers: { 'X-CSRF-Token': await csrf() }, data: { login, password } })
      return res
    }
    const pw1 = randomBytes(24).toString('hex')
    const pw2 = randomBytes(24).toString('hex')
    await activate('lead08check', codeA, pw1)
    await activate('member08check', codeR, pw2)
    assert.equal((await login('lead08check', pw1)).status(), 204)
    const me = await (await api.get('/api/v1/me')).json()
    assert(JSON.stringify(me).includes('M6-08 独立研究项目'), 'CLI 创建的项目未出现在登录结果')
    checks.push('password-set+login+browser-visible-project')
    // 停用普通账号：其现有会话下一次请求失效，新登录被拒；负责人会话仍可用。
    const apiM = await request.newContext({ ignoreHTTPSErrors: true, baseURL: base })
    const csrfM = (await (await apiM.get('/api/v1/auth/csrf')).json()).token
    const loginM = await apiM.post('/api/v1/auth/login', { headers: { 'X-CSRF-Token': csrfM }, data: { login: 'member08check', password: pw2 } })
    assert.equal(loginM.status(), 204)
    assert.equal((await apiM.get('/api/v1/me')).status(), 200)
    await manage(cfg, 'disable', 'member08check')
    assert.notEqual((await apiM.get('/api/v1/me')).status(), 200)
    const api2 = await request.newContext({ ignoreHTTPSErrors: true, baseURL: base })
    const csrf2 = (await (await api2.get('/api/v1/auth/csrf')).json()).token
    const re = await api2.post('/api/v1/auth/login', { headers: { 'X-CSRF-Token': csrf2 }, data: { login: 'member08check', password: pw2 } })
    assert.notEqual(re.status(), 204)
    assert.equal((await api.get('/api/v1/me')).status(), 200); checks.push('disable-invalidates-session-rejects-login')
    const enabledCode = await manage(cfg, 'enable', 'member08check')
    assert(/^[0-9a-f]{64}$/.test(enabledCode) && enabledCode !== codeR)
    const api3 = await request.newContext({ ignoreHTTPSErrors: true, baseURL: base })
    const csrf3 = (await (await api3.get('/api/v1/auth/csrf')).json()).token
    const oldCode = await api3.post('/api/v1/auth/password', { headers: { 'X-CSRF-Token': csrf3 }, data: { login: 'member08check', code: codeR, password: pw2 } })
    assert.equal(oldCode.status(), 400)
    const newCode = await api3.post('/api/v1/auth/password', { headers: { 'X-CSRF-Token': csrf3 }, data: { login: 'member08check', code: enabledCode, password: pw2 } })
    assert.equal(newCode.status(), 204); checks.push('enable-one-time-code-rotated')
    await api.dispose(); await api2.dispose(); await api3.dispose(); await apiM.dispose()
  })
  console.log('PASS M6-08 account CLI', JSON.stringify({ checks, checksCount: checks.length }))
})
