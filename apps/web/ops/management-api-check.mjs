// M6-09B 管理后台后端业务与接口专项（真实 Spring Boot + 隔离 PostgreSQL 副本，无浏览器 UI）。
// 覆盖：账号创建/激活/重置/停用恢复/会话失效/角色与最后超级管理员保护、创建项目权限、项目筹备与生命周期、
// 成员与移交、邀请有效期/次数/撤销/归档/邀请人失权、空项目软删除与并发、特殊访问独立审批边界、
// 通知去重与已读、CSV 批量导入、设置/维护模式真实拦截、审计/运行状态/备份接口。
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { request } from 'playwright-core'
import { lab } from './lab.mjs'
import { service, base } from './service.mjs'
import { migrate } from '../release.mjs'
import { manage } from '../account.mjs'

let checks = 0
const ok = name => { checks++; console.log('  ✓ ' + name) }
const sfx = randomBytes(3).toString('hex')
const pw = () => randomBytes(12).toString('hex')

class Api {
  constructor(ctx) { this.ctx = ctx }
  static async anon() { return new Api(await request.newContext({ ignoreHTTPSErrors: true, baseURL: base })) }
  async csrf() { return (await (await this.ctx.get('/api/v1/auth/csrf')).json()).token }
  async parse(res) { const text = await res.text(); let body = null; try { body = text ? JSON.parse(text) : null } catch { body = text } return { status: res.status(), body } }
  async call(method, path, data) {
    const headers = { 'X-CSRF-Token': await this.csrf() }
    const opts = { method, headers }
    if (data !== undefined) { headers['Content-Type'] = 'application/json'; opts.data = data }
    return this.parse(await this.ctx.fetch('/api/v1' + path, opts))
  }
  async upload(path, field, name, mime, buffer) {
    return this.parse(await this.ctx.fetch('/api/v1' + path, { method: 'POST', headers: { 'X-CSRF-Token': await this.csrf() }, multipart: { [field]: { name, mimeType: mime, buffer } } }))
  }
  async getRaw(path) { return this.ctx.get('/api/v1' + path) }
  async login(login, password) { const r = await this.call('POST', '/auth/login', { login, password }); assert.equal(r.status, 204, 'login ' + login + ' -> ' + r.status); return this }
  async activate(login, code, password) { const r = await this.call('POST', '/auth/password', { login, code, password }); assert.equal(r.status, 204, 'activate ' + login + ' -> ' + r.status + ' ' + JSON.stringify(r.body)); return this }
}

await lab(async ctx => {
  const cfg = { LAS_JDBC: 'jdbc:postgresql://127.0.0.1:' + ctx.port + '/annotation_rehearsal', LAS_OWNER_PASSWORD: ctx.secrets.owner }
  migrate(cfg)
  const adminLogin = 'apiadmin' + sfx, adminPw = pw()
  const adminCode = await manage(cfg, 'create', adminLogin)
  const q = (sql, params = []) => ctx.db.query(sql, params).then(r => r.rows)
  const one = async (sql, params = []) => (await q(sql, params))[0]

  await service(ctx, ctx.port, async () => {
    const admin = await Api.anon()
    await admin.activate(adminLogin, adminCode, adminPw); await manage(cfg, 'superadmin', adminLogin); await admin.login(adminLogin, adminPw)
    const adminId = (await admin.call('GET', '/me')).body.user_id
    const createUser = async (login, opts = {}) => {
      const password = pw()
      const r = await admin.call('POST', '/admin/users', { login, display_name: opts.name || ('用户' + login.slice(-4)), email: login + '@example.edu.cn', school: '南京大学', college: '法学院', team: '研究组', system_role: opts.role || 'USER', can_create_projects: Boolean(opts.creator) })
      assert.equal(r.status, 200, 'create ' + login + ' -> ' + JSON.stringify(r.body))
      const client = await Api.anon(); await client.activate(login, r.body.activation_code, password); await client.login(login, password)
      return { login, password, id: r.body.id, code: r.body.activation_code, path: r.body.activation_path, client }
    }
    const L = k => k + sfx
    const u1 = await createUser(L('apiown')), u2 = await createUser(L('apiann1')), u3 = await createUser(L('apiann2')), u4 = await createUser(L('apilead'))
    const staff2 = await createUser(L('apistaff'), { role: 'ADMIN' })
    ok('管理员 API 创建并激活 A/B/C/D 与一名系统管理员（ADMIN）')

    // ---------- 用户管理 / 会话 ----------
    assert.equal((await u1.client.call('GET', '/admin/users')).status, 403)
    const list = await admin.call('GET', '/admin/users?q=' + encodeURIComponent(L('apiown')))
    assert.equal(list.status, 200); assert.equal(list.body.total, 1)
    const edit = await admin.call('PUT', '/admin/users/' + u1.id, { display_name: '测试负责人（改）', email: u1.login + '@example.edu.cn', school: '南京大学', college: '法学院（改）', team: '组', reason: 'API 修改' })
    assert.equal(edit.status, 200)
    assert.equal((await one('SELECT display_name,college FROM users WHERE id=$1', [u1.id])).college, '法学院（改）')
    ok('用户搜索与资料修改')
    // 重置密码使旧会话失效；旧密码不能登录；新设置码一次性
    const reset = await admin.call('POST', '/admin/users/' + u2.id + '/reset-password', { reason: '忘记密码' })
    assert.equal(reset.status, 200); assert.match(reset.body.activation_code, /^[0-9a-f]{64}$/)
    assert.equal((await u2.client.call('GET', '/me')).status, 401)
    assert.equal((await u2.client.call('POST', '/auth/login', { login: u2.login, password: u2.password })).status, 401)
    assert.equal((await (await Api.anon()).call('POST', '/auth/password', { login: u2.login, code: u2.code, password: u2.password })).status, 400)
    u2.password = pw(); const u2b = await Api.anon(); await u2b.activate(u2.login, reset.body.activation_code, u2.password); await u2b.login(u2.login, u2.password)
    assert.equal((await u2b.call('POST', '/auth/password', { login: u2.login, code: reset.body.activation_code, password: pw() })).status, 400)
    ok('重置密码：旧会话立即 401、旧密码与旧设置码失效、新设置码一次性')
    // 停用 / 恢复；恢复后需重新设置密码且停用前旧会话不复活
    const dis = await admin.call('POST', '/admin/users/' + u2.id + '/disable', { reason: 'API 停用' })
    assert.equal(dis.status, 200); assert.equal((await u2b.call('GET', '/me')).status, 401)
    assert.equal((await (await Api.anon()).call('POST', '/auth/login', { login: u2.login, password: u2.password })).status, 401)
    const ena = await admin.call('POST', '/admin/users/' + u2.id + '/enable', { reason: 'API 恢复' })
    assert.equal(ena.status, 200); assert.match(ena.body.activation_code, /^[0-9a-f]{64}$/)
    assert.equal((await (await Api.anon()).call('POST', '/auth/password', { login: u2.login, code: reset.body.activation_code, password: u2.password })).status, 400)
    u2.password = pw(); const u2c = await Api.anon(); await u2c.activate(u2.login, ena.body.activation_code, u2.password); await u2c.login(u2.login, u2.password)
    assert.equal((await u2b.call('GET', '/me')).status, 401, '停用前的旧会话在恢复后也不能复活')
    u2.client = u2c
    ok('停用/恢复：恢复发新设置码，旧设置码与停用前旧会话不复活')
    // 结束全部会话
    assert.equal((await admin.call('POST', '/admin/users/' + u3.id + '/revoke-sessions')).status, 200)
    assert.equal((await u3.client.call('GET', '/me')).status, 401)
    u3.client = await (await Api.anon()).login(u3.login, u3.password)
    ok('结束全部登录会话后旧 Cookie 失效，可重新登录')
    // 角色：非超级管理员不能创建/提升管理员；最后一位超级管理员保护
    assert.equal((await staff2.client.call('POST', '/admin/users', { login: L('badadmin'), display_name: 'x', system_role: 'ADMIN' })).status, 403)
    assert.equal((await staff2.client.call('PUT', '/admin/users/' + u4.id + '/role', { system_role: 'ADMIN', reason: 'x' })).status, 403)
    assert.equal((await admin.call('PUT', '/admin/users/' + adminId + '/role', { system_role: 'ADMIN', reason: 'x' })).status, 409)
    assert.equal((await admin.call('POST', '/admin/users/' + adminId + '/disable', { reason: 'x' })).status, 409)
    assert.equal((await admin.call('PUT', '/admin/users/' + u4.id + '/role', { system_role: 'SUPER_ADMIN', reason: 'API 提升' })).status, 200)
    assert.equal((await u4.client.call('GET', '/me')).body.system_role, 'SUPER_ADMIN')
    assert.equal((await admin.call('PUT', '/admin/users/' + u4.id + '/role', { system_role: 'USER', reason: 'API 降级' })).status, 200)
    assert.equal((await staff2.client.call('POST', '/admin/users/' + adminId + '/reset-password', { reason: 'x' })).status, 403)
    ok('系统角色管理、非超管提权被拒、最后一位超级管理员不可停用或自降')
    // 项目创建权限
    assert.equal((await u1.client.call('POST', '/projects', { name: '无权限不应创建 ' + sfx })).status, 403)
    assert.equal((await admin.call('PUT', '/admin/users/' + u1.id + '/project-creator', { allowed: true, reason: 'API 授予' })).status, 200)
    let me = await u1.client.call('GET', '/me'); assert.equal(me.body.can_create_projects, true); assert.ok(me.body.user_id)
    assert.equal((await admin.call('PUT', '/admin/users/' + u1.id + '/project-creator', { allowed: false, reason: 'API 收回' })).status, 200)
    me = await u1.client.call('GET', '/me'); assert.equal(me.body.can_create_projects, false)
    assert.equal((await u1.client.call('POST', '/projects', { name: '收回后不应创建 ' + sfx })).status, 403)
    assert.equal((await admin.call('PUT', '/admin/users/' + u1.id + '/project-creator', { allowed: true, reason: 'API 重新授予' })).status, 200)
    ok('项目创建权限的授予、收回及对 POST /projects 的即时生效')

    // ---------- 项目筹备与生命周期 ----------
    const pname = 'API 侵权研究 ' + sfx
    const pcode = 'API-' + sfx.toUpperCase()
    const created = await u1.client.call('POST', '/projects', { name: pname, code: pcode, description: 'API 建立', project_type: 'RESEARCH', college: '法学院', team: '组', expected_end: '2027-01-10' })
    assert.equal(created.status, 200); const id = created.body.project_id
    assert.equal((await u2.client.call('POST', '/projects', { name: '不应成功 ' + sfx })).status, 403)
    const drafts = await u1.client.call('GET', '/projects/drafts'); assert.deepEqual(drafts.body.items.map(x => x.project_id), [id])
    assert.deepEqual((await u2.client.call('GET', '/projects/drafts')).body.items, [])
    let setup = await u1.client.call('GET', '/projects/' + id + '/setup')
    assert.equal(setup.status, 200); assert.equal(setup.body.project.expected_end, '2027-01-10'); assert.equal(setup.body.guide.version, 'v1.2'); assert.deepEqual(setup.body.blockers, [])
    assert.equal((await u2.client.call('GET', '/projects/' + id + '/setup')).status, 403)
    assert.equal((await u1.client.call('PUT', '/projects/' + id, { name: pname + '（改）', description: '更新说明', college: '法学院', team: '新组', expected_end: '2027-02-01' })).status, 200)
    assert.equal((await u1.client.call('PUT', '/projects/' + id, { name: pname, expected_end: '2027-13-40' })).status, 422)
    ok('创建 DRAFT 项目、指南 v1.2 初始化、/projects/drafts 恢复列表、setup 仅负责人可读、基本信息更新与日期校验')
    const addMember = (login, caps, previous = []) => u1.client.call('PUT', '/projects/' + id + '/members', { login, previous, capabilities: caps })
    assert.equal((await addMember(u2.login, ['ANNOTATE'])).status, 200)
    assert.equal((await addMember(u3.login, ['ANNOTATE'])).status, 200)
    assert.equal((await addMember(u4.login, ['LEAD_REVIEW'])).status, 200)
    assert.equal((await addMember(u3.login, ['ANNOTATE'], ['ANNOTATE'])).status, 200, '重复同角色应为幂等成功')
    assert.equal((await addMember(u3.login, ['LEAD_REVIEW'], ['ANNOTATE'])).status, 200, 'previous 与当前一致时可变更为裁定者')
    assert.equal((await addMember(u3.login, ['ANNOTATE'], ['ANNOTATE'])).status, 409, 'previous 与当前权限不一致必须冲突')
    assert.equal((await addMember(u3.login, ['ANNOTATE'], ['LEAD_REVIEW'])).status, 200, '按最新 previous 恢复为标注员')
    // 既有触发器：降权会立即失效该成员旧会话（角色测试中撤销过 u3 的标注员权限），重新登录以继续后续步骤。
    u3.client = await (await Api.anon()).login(u3.login, u3.password)
    assert.equal((await addMember('missing' + sfx, ['ANNOTATE'])).status, 422)
    const cand = await u1.client.call('GET', '/projects/' + id + '/member-candidates?q=' + encodeURIComponent(u3.login))
    assert.ok(cand.body.items.some(x => x.login === u3.login))
    assert.equal((await u2.client.call('GET', '/projects/' + id + '/member-candidates?q=' + encodeURIComponent(u3.login))).status, 403)
    setup = await u1.client.call('GET', '/projects/' + id + '/setup'); assert.equal(setup.body.members.length, 4)
    ok('成员搜索（最小字段）、添加/重复幂等/乐观并发 previous 校验、非负责人不可搜索')
    let r = await u1.client.call('POST', '/projects/' + id + '/start', {}); assert.equal(r.status, 200); assert.equal(r.body.status, 'IN_PROGRESS')
    r = await u1.client.call('POST', '/projects/' + id + '/start', {}); assert.equal(r.status, 200); assert.equal(r.body.status, 'IN_PROGRESS')
    assert.equal((await one("SELECT count(*)::int n FROM management_audit_events WHERE project_id=$1 AND action='PROJECT_STARTED'", [id])).n, 1)
    assert.equal((await one("SELECT count(*)::int n FROM notifications WHERE dedupe_key LIKE $1", ['PROJECT_STARTED:' + id + ':%'])).n, 4)
    ok('启动项目：幂等重复点击不重复审计/通知，4 名成员各一条 PROJECT_STARTED 通知')
    assert.equal((await u1.client.call('POST', '/projects/' + id + '/pause', {})).status, 400)
    assert.equal((await u1.client.call('POST', '/projects/' + id + '/pause', { reason: 'API 暂停核对' })).body.status, 'PAUSED')
    assert.equal((await addMember(u2.login, ['ANNOTATE', 'LEAD_REVIEW'], ['ANNOTATE'])).status, 409)
    assert.equal((await u1.client.call('PUT', '/projects/' + id, { name: pname })).status, 409)
    assert.equal((await u1.client.call('POST', '/projects/' + id + '/resume', {})).body.status, 'IN_PROGRESS')
    assert.equal((await u1.client.call('POST', '/projects/' + id + '/complete', {})).body.status, 'COMPLETED')
    assert.equal((await u1.client.call('POST', '/projects/' + id + '/archive', { reason: 'API 归档' })).body.status, 'ARCHIVED')
    let row = await one('SELECT status,active FROM projects WHERE id=$1', [id]); assert.deepEqual([row.status, row.active], ['ARCHIVED', true])
    assert.equal((await u1.client.call('POST', '/projects/' + id + '/restore', {})).body.status, 'IN_PROGRESS')
    ok('暂停原因必填、暂停期间写入被拒、恢复/完成/归档(active=true)/恢复归档状态机')
    // 移交：非成员员工不可；负责人可移交；旧负责人降权且旧会话失效
    assert.equal((await admin.call('POST', '/projects/' + id + '/transfer', { new_owner_login: u2.login, keep_old_as_member: true, reason: 'x' })).status, 403)
    assert.equal((await u1.client.call('POST', '/projects/' + id + '/transfer', { new_owner_login: 'missing' + sfx, keep_old_as_member: true, reason: 'x' })).status, 422)
    assert.equal((await u1.client.call('POST', '/projects/' + id + '/transfer', { new_owner_login: u2.login, keep_old_as_member: true, reason: 'API 移交' })).status, 200)
    row = await one('SELECT o.login FROM projects p JOIN users o ON o.id=p.owner_id WHERE p.id=$1', [id]); assert.equal(row.login, u2.login)
    let m = await one("SELECT active,can_manage FROM project_members x JOIN users u ON u.id=x.user_id WHERE x.project_id=$1 AND u.login=$2", [id, u1.login]); assert.deepEqual([m.active, m.can_manage], [true, false])
    assert.equal((await u1.client.call('GET', '/me')).status, 401, '失去管理角色后旧会话应失效')
    u1.client = await (await Api.anon()).login(u1.login, u1.password)
    assert.equal((await u1.client.call('GET', '/projects/' + id + '/setup')).status, 403)
    ok('移交负责人仅项目负责人可执行；接任者获管理角色，原负责人保留非管理成员；旧会话失效')

    // ---------- 邀请 ----------
    const inv = (caps, hours = 24, max_uses = 1) => u2.client.call('POST', '/projects/' + id + '/invites', { capabilities: caps, expires_hours: hours, max_uses })
    assert.equal((await inv(['EXPORT'])).status, 403, '不能授予超出邀请人自身权限的角色（u2 无 EXPORT）')
    assert.equal((await inv([])).status, 422)
    const i1 = await inv(['ANNOTATE']); assert.equal(i1.status, 200)
    const pub = await Api.anon()
    let pubInv = await pub.call('GET', '/public/invites/' + i1.body.token); assert.equal(pubInv.status, 200); assert.equal(pubInv.body.project_name, pname + '（改）')
    const invUserLogin = L('apiinv'), invPw = pw()
    let reg = await pub.call('POST', '/public/invites/' + i1.body.token + '/register', { login: invUserLogin, password: invPw, display_name: '邀请注册用户', email: invUserLogin + '@example.edu.cn', college: '法学院' }); assert.equal(reg.status, 200)
    const invUser = await (await Api.anon()).login(invUserLogin, invPw); let im = await invUser.call('GET', '/me'); assert.ok(im.body.projects.some(p => p.project_id === id))
    assert.equal((await pub.call('POST', '/public/invites/' + i1.body.token + '/register', { login: L('apiinv2'), password: invPw, display_name: '重复使用', email: L('apiinv2') + '@example.edu.cn' })).status === 200, false)
    ok('邀请链接公开信息、新用户注册即加入、一次性邀请不可重复使用')
    assert.ok([404, 409].includes((await u3.client.call('POST', '/invites/' + i1.body.token + '/accept', {})).status), '已用完的一次性邀请对已有用户同样失效')
    const i2 = await inv(['ANNOTATE'], 24, 3)
    const outsider = await createUser(L('apiout'))
    const changedAccount = await outsider.client.call('POST', '/invites/' + i2.body.token + '/accept', { expected_user_id: adminId })
    assert.equal(changedAccount.status, 409)
    assert.equal(changedAccount.body.code, 'INVITE_ACCOUNT_CHANGED')
    assert.equal((await one('SELECT used_count FROM invites WHERE id=$1', [i2.body.id])).used_count, 0)
    let acc = await outsider.client.call('POST', '/invites/' + i2.body.token + '/accept', {}); assert.equal(acc.status, 200); assert.equal(acc.body.already_member, false)
    acc = await outsider.client.call('POST', '/invites/' + i2.body.token + '/accept', {}); assert.equal(acc.body.already_member, true)
    assert.equal((await one('SELECT used_count FROM invites WHERE id=$1', [i2.body.id])).used_count, 1, '已是成员重复接受不消耗次数')
    acc = await u3.client.call('POST', '/invites/' + i2.body.token + '/accept', {}); assert.equal(acc.status, 200); assert.equal(acc.body.already_member, true)
    assert.equal((await one('SELECT used_count FROM invites WHERE id=$1', [i2.body.id])).used_count, 1, '项目已有成员接受邀请不消耗次数')
    ok('已有用户登录后接受邀请加入；已是成员重复接受不额外消耗次数')
    // 撤销 / 过期
    assert.equal((await u2.client.call('DELETE', '/projects/' + id + '/invites/' + i2.body.id)).status, 200)
    assert.ok([404, 409].includes((await pub.call('GET', '/public/invites/' + i2.body.token)).status))
    const i3 = await inv(['ANNOTATE'], 1, 1)
    await ctx.db.query("UPDATE invites SET expires_at=now()-interval '1 minute' WHERE id=$1", [i3.body.id])
    assert.ok([404, 409].includes((await pub.call('GET', '/public/invites/' + i3.body.token)).status))
    ok('撤销邀请与过期邀请立即失效')
    // 归档后邀请失效；恢复后可用
    const i4 = await inv(['ANNOTATE'], 48, 1); assert.equal((await pub.call('GET', '/public/invites/' + i4.body.token)).status, 200)
    assert.equal((await u2.client.call('POST', '/projects/' + id + '/pause', { reason: '归档前暂停' })).status, 200)
    assert.equal((await u2.client.call('POST', '/projects/' + id + '/archive', { reason: 'API 归档验证邀请' })).status, 200)
    let arcInv = await pub.call('GET', '/public/invites/' + i4.body.token); assert.equal(arcInv.status, 409); assert.equal(arcInv.body.code, 'INVITE_INVALID')
    assert.equal((await u2.client.call('POST', '/projects/' + id + '/invites', { capabilities: ['ANNOTATE'], expires_hours: 24, max_uses: 1 })).status, 409)
    assert.equal((await u2.client.call('POST', '/projects/' + id + '/restore', {})).status, 200)
    assert.equal((await pub.call('GET', '/public/invites/' + i4.body.token)).status, 200)
    ok('归档后邀请读取与新建均被拒（409 INVITE_INVALID），恢复归档后未过期邀请恢复可用')
    // 邀请人失去权限后邀请失效
    const i5 = await inv(['ANNOTATE'], 48, 1)
    assert.equal((await u2.client.call('POST', '/projects/' + id + '/transfer', { new_owner_login: u1.login, keep_old_as_member: true, reason: 'API 交回' })).status, 200)
    const deadInv = await pub.call('GET', '/public/invites/' + i5.body.token); assert.equal(deadInv.status, 409); assert.equal(deadInv.body.code, 'INVITE_INVALID')
    u2.client = await (await Api.anon()).login(u2.login, u2.password)
    ok('邀请人失去管理权限后其邀请立即失效')

    // ---------- 空项目软删除与并发 ----------
    assert.equal((await u1.client.call('POST', '/projects/' + id + '/complete', {})).body.status, 'COMPLETED', '恢复归档后回到进行中，可完成任务数为 0 的项目')
    // 非空项目删除（测试夹具：直接插入一条文书元数据，仅用于构造非空项目）
    await ctx.db.query("INSERT INTO documents(project_id,title) VALUES ($1,'API 测试夹具文书')", [id])
    const delNonEmpty = await u1.client.call('POST', '/projects/' + id + '/delete', { confirm_name: pname + '（改）', reason: '尝试删除非空' })
    assert.equal(delNonEmpty.status, 409); assert.equal(delNonEmpty.body.code, 'PROJECT_NOT_EMPTY')
    const impactNonEmpty = await u1.client.call('GET', '/projects/' + id + '/delete-impact'); assert.equal(impactNonEmpty.body.empty, false)
    await ctx.db.query("DELETE FROM documents WHERE project_id=$1 AND title='API 测试夹具文书'", [id])
    ok('非空项目删除被服务端拒绝（409 PROJECT_NOT_EMPTY），删除影响接口如实报告')
    const mkEmpty = async name => { const x = await u1.client.call('POST', '/projects', { name, code: 'E' + randomBytes(4).toString('hex').toUpperCase() }); assert.equal(x.status, 200); return x.body.project_id }
    const e2 = await mkEmpty('API 空项目二 ' + sfx)
    let imp = await u1.client.call('GET', '/projects/' + e2 + '/delete-impact'); assert.equal(imp.status, 200); assert.equal(imp.body.empty, true)
    assert.equal((await u1.client.call('POST', '/projects/' + e2 + '/delete', { confirm_name: '名称不匹配', reason: 'x' })).status, 422)
    assert.equal((await u2.client.call('POST', '/projects/' + e2 + '/delete', { confirm_name: 'API 空项目二 ' + sfx, reason: 'x' })).status, 403)
    assert.equal((await u1.client.call('POST', '/projects/' + e2 + '/delete', { confirm_name: 'API 空项目二 ' + sfx, reason: 'API 软删除' })).status, 200)
    row = await one('SELECT status,active FROM projects WHERE id=$1', [e2]); assert.deepEqual([row.status, row.active], ['DELETED', false])
    assert.equal((await u1.client.call('GET', '/me')).status, 401, '删除导致成员停用，旧会话按触发器失效')
    u1.client = await (await Api.anon()).login(u1.login, u1.password)
    assert.equal((await u1.client.call('GET', '/projects/' + e2 + '/documents?limit=10')).status, 404)
    assert.equal((await u1.client.call('POST', '/projects/' + e2 + '/delete', { confirm_name: 'API 空项目二 ' + sfx, reason: 'x' })).status, 404)
    const auditDel = await one("SELECT count(*)::int n FROM management_audit_events WHERE project_id=$1 AND action='PROJECT_DELETED'", [e2]); assert.equal(auditDel.n, 1)
    ok('空项目软删除：名称确认、仅负责人、DELETED+active=false、旧项目链接 404、保留一条审计；成员旧会话失效')
    const e3 = await mkEmpty('API 空项目并发 ' + sfx)
    const [d1, d2] = await Promise.all([
      u1.client.call('POST', '/projects/' + e3 + '/delete', { confirm_name: 'API 空项目并发 ' + sfx, reason: '并发 A' }),
      u1.client.call('POST', '/projects/' + e3 + '/delete', { confirm_name: 'API 空项目并发 ' + sfx, reason: '并发 B' }),
    ])
    const statuses = [d1.status, d2.status].sort()
    assert.equal(statuses[0], 200); assert.ok([401, 403, 404, 409].includes(statuses[1]), '并发删除只允许一次成功（另一次因会话/权限失效或项目已删除被拒），实际 ' + JSON.stringify(statuses))
    row = await one('SELECT status,active FROM projects WHERE id=$1', [e3]); assert.deepEqual([row.status, row.active], ['DELETED', false])
    assert.equal((await one("SELECT count(*)::int n FROM management_audit_events WHERE project_id=$1 AND action='PROJECT_DELETED'", [e3])).n, 1)
    ok('同一空项目并发删除只发生一次成功与一条 PROJECT_DELETED 审计')
    u1.client = await (await Api.anon()).login(u1.login, u1.password)

    // ---------- 特殊访问 ----------
    assert.equal((await admin.call('POST', '/admin/special-access', { project_id: id, scopes: ['DRAFTS'], hours: 1, reason: '越界范围' })).status, 422)
    assert.equal((await admin.call('POST', '/admin/special-access', { project_id: id, scopes: ['TEXT'], hours: 25, reason: '超期限' })).status, 422)
    let sa = await admin.call('POST', '/admin/special-access', { project_id: id, scopes: ['TEXT', 'FINAL_RESULTS'], hours: 1, reason: 'API 排查只读内容' })
    assert.equal(sa.status, 200); const saId = sa.body.id; assert.equal(sa.body.approver_id, u1.id)
    assert.equal((await staff2.client.call('POST', '/access-approvals/' + saId + '/approve', { reason: '其他管理员代批' })).status, 403)
    assert.equal((await admin.call('POST', '/access-approvals/' + saId + '/approve', { reason: '申请人自批' })).status, 403)
    assert.equal((await u1.client.call('GET', '/admin/special-access/' + saId + '/content')).status, 403, '批准前不能读取')
    const own = await u1.client.call('GET', '/access-approvals'); assert.ok(own.body.items.some(x => x.id === saId))
    assert.ok((await admin.call('GET', '/access-approvals')).body.items.every(x => x.id !== saId), '待审批列表不向其他管理员暴露')
    assert.equal((await u1.client.call('POST', '/access-approvals/' + saId + '/approve', { reason: '负责人同意只读排查' })).status, 200)
    let content = await admin.call('GET', '/admin/special-access/' + saId + '/content'); assert.equal(content.status, 200)
    assert.equal(content.body.read_only, true); assert.deepEqual(content.body.scopes, ['TEXT', 'FINAL_RESULTS']); assert.ok(Array.isArray(content.body.documents)); assert.ok(Array.isArray(content.body.final_results))
    assert.equal((await one("SELECT count(*)::int n FROM management_audit_events WHERE action='SPECIAL_ACCESS_VIEWED' AND object_id=$1", [saId])).n, 1)
    assert.equal((await u1.client.call('POST', '/admin/special-access/' + saId + '/revoke', { reason: '负责人提前撤销' })).status, 200)
    assert.equal((await admin.call('GET', '/admin/special-access/' + saId + '/content')).status, 403)
    assert.equal((await admin.call('POST', '/admin/special-access/' + saId + '/revoke', { reason: '重复撤销' })).status, 409)
    ok('特殊访问只能由独立项目负责人批准：越界/超期范围被拒、其他管理员/申请人不能审批、批准后仅请求人限时只读、查看入审计、负责人可提前撤销')
    let sa2 = await admin.call('POST', '/admin/special-access', { project_id: id, scopes: ['TEXT'], hours: 2, reason: 'API 验证到期' })
    assert.equal((await u1.client.call('POST', '/access-approvals/' + sa2.body.id + '/approve', { reason: '同意' })).status, 200)
    await ctx.db.query("UPDATE special_access_requests SET expires_at=now()-interval '1 minute' WHERE id=$1", [sa2.body.id])
    let exp = await admin.call('GET', '/admin/special-access/' + sa2.body.id + '/content'); assert.equal(exp.status, 403); assert.equal(exp.body.code, 'ACCESS_EXPIRED')
    assert.equal((await one('SELECT status FROM special_access_requests WHERE id=$1', [sa2.body.id])).status, 'EXPIRED')
    ok('特殊访问到期后内容接口 403 ACCESS_EXPIRED 且数据库状态落为 EXPIRED')
    const adminProject = await admin.call('POST', '/projects', { name: '管理员自持项目 ' + sfx }); assert.equal(adminProject.status, 200)
    const self = await admin.call('POST', '/admin/special-access', { project_id: adminProject.body.project_id, scopes: ['TEXT'], hours: 1, reason: '自己负责的项目' })
    assert.equal(self.status, 409); assert.equal(self.body.code, 'SELF_APPROVAL_FORBIDDEN')
    assert.equal((await one('SELECT count(*)::int n FROM special_access_requests WHERE project_id=$1', [adminProject.body.project_id])).n, 0)
    const orphanId = (await ctx.db.query("INSERT INTO projects(name,active,code,status,owner_id) VALUES ($1,true,$2,'IN_PROGRESS',NULL) RETURNING id", ['无负责人历史项目 ' + sfx, 'ORPHAN-' + sfx.toUpperCase()])).rows[0].id
    const noOwner = await admin.call('POST', '/admin/special-access', { project_id: orphanId, scopes: ['TEXT'], hours: 1, reason: '缺少负责人' })
    assert.equal(noOwner.status, 409); assert.equal(noOwner.body.code, 'NO_ELIGIBLE_APPROVER')
    ok('负责人是申请人时拒绝自批申请；无负责人项目缺少独立审批人时拒绝，不转交其他管理员')

    // ---------- 通知 ----------
    const n1 = await u1.client.call('GET', '/notifications?limit=100'); assert.equal(n1.status, 200); assert.ok(n1.body.items.length > 0); const firstUnread = n1.body.items.find(x => !x.read_at); assert.ok(firstUnread)
    const unreadBefore = n1.body.unread
    assert.equal((await u1.client.call('POST', '/notifications/' + firstUnread.id + '/read', {})).status, 200)
    assert.equal((await u1.client.call('POST', '/notifications/' + firstUnread.id + '/read', {})).status, 200, '重复标记已读幂等')
    const n2 = await u1.client.call('GET', '/notifications/unread-count'); assert.equal(n2.body.unread, unreadBefore - 1)
    const otherNotice = await one("SELECT n.id FROM notifications n JOIN users u ON u.id=n.user_id WHERE u.login=$1 LIMIT 1", [u2.login])
    assert.equal((await u1.client.call('POST', '/notifications/' + otherNotice.id + '/read', {})).status, 404)
    await u1.client.call('POST', '/notifications/read-all', {}); assert.equal((await u1.client.call('GET', '/notifications/unread-count')).body.unread, 0)
    const kinds = await q("SELECT kind,count(*)::int n FROM notifications n JOIN users u ON u.id=n.user_id WHERE u.login=$1 GROUP BY kind ORDER BY kind", [u1.login])
    const kindMap = Object.fromEntries(kinds.map(x => [x.kind, x.n])); assert.ok(kindMap.CREATOR_REQUESTED >= 1 || kindMap.PROJECT_CREATOR_GRANTED >= 1 || kindMap.PROJECT_STARTED >= 1)
    ok('通知：真实事件生成、重复标记已读幂等、不能已读他人通知、未读计数与全部已读准确')

    // ---------- CSV 批量导入 ----------
    const tpl = await admin.getRaw('/admin/users/import-template'); assert.equal(tpl.status(), 200)
    const bytes = Buffer.from(await tpl.body()); assert.deepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF], '模板 UTF-8 BOM')
    assert.match(tpl.headers()['content-type'] || '', /text\/csv/)
    const loginA = L('apicsv1'), loginB = L('apicsv2')
    const csv = ['display_name,login,email,school,college,team', '导入甲,' + loginA + ',' + loginA + '@example.edu.cn,南京大学,法学院,组', '重复用户,' + u1.login + ',dup-' + sfx + '@example.edu.cn,南京大学,法学院,组', '非法登录,Bad Login,bad-' + sfx + '@example.edu.cn,,,', '导入乙,' + loginB + ',' + loginB + '@example.edu.cn,南京大学,法学院,组', ''].join('\n')
    let pre = await admin.upload('/admin/users/imports/preflight', 'file', 'users.csv', 'text/csv', Buffer.from('\uFEFF' + csv, 'utf8'))
    assert.equal(pre.status, 200, JSON.stringify(pre.body)); assert.equal(pre.body.rows.length, 4); assert.equal(pre.body.ready, 2); assert.equal(pre.body.errors, 2)
    assert.ok(pre.body.rows.find(x => x.login === u1.login).errors.join().includes('账号已存在'))
    assert.ok(pre.body.rows.find(x => x.line === 4).errors.length > 0)
    const commit = await admin.call('POST', '/admin/users/imports/' + pre.body.id + '/commit', {}); assert.equal(commit.status, 200)
    assert.equal(commit.body.created.length, 2); assert.equal(commit.body.skipped.length, 2); assert.match(commit.body.created[0].activation_code, /^[0-9a-f]{64}$/)
    assert.equal((await admin.call('POST', '/admin/users/imports/' + pre.body.id + '/commit', {})).status, 409, '重复提交保护')
    const createdU = await Api.anon(); await createdU.activate(loginA, commit.body.created.find(x => x.login === loginA).activation_code, pw())
    assert.equal((await admin.upload('/admin/users/imports/preflight', 'file', 'wrong.csv', 'text/csv', Buffer.from('name,login\nabc,def\n'))).status, 422)
    await admin.call('POST', '/admin/users/imports/' + (await admin.upload('/admin/users/imports/preflight', 'file', 'u2.csv', 'text/csv', Buffer.from('display_name,login,email,school,college,team\n重复提交,' + L('apicsv3') + ',' + L('apicsv3') + '@example.edu.cn,,,\n'))).body.id + '/commit', {})
    ok('CSV 批量导入：模板带 UTF-8 BOM、中文/重复/格式错误行定位预检、确认导入仅创建可导入行、重复提交 409、错误表头 422')

    // ---------- 设置 / 维护模式 / 运行与备份 ----------
    assert.equal((await admin.call('GET', '/admin/audit?action=USER_DISABLED')).body.items.length > 0, true)
    assert.equal((await admin.call('GET', '/admin/audit?action=PROJECT_DELETED')).body.items.length > 0, true)
    assert.equal((await u1.client.call('GET', '/admin/audit')).status, 403)
    assert.equal((await staff2.client.call('PUT', '/admin/settings', { login_notice: '不应成功' })).status, 403)
    assert.equal((await admin.call('PUT', '/admin/settings', { login_notice: 'API 公告 ' + sfx, registration_enabled: false, invitation_enabled: false, maintenance: false, default_invite_hours: 48 })).status, 200)
    const pubCfg = await (await Api.anon()).call('GET', '/public/config'); assert.equal(pubCfg.body.login_notice, 'API 公告 ' + sfx); assert.equal(pubCfg.body.registration_enabled, false); assert.equal(pubCfg.body.invitation_enabled, false)
    assert.equal((await (await Api.anon()).call('POST', '/public/registrations', { login: L('apireg'), display_name: '注册者', email: L('apireg') + '@example.edu.cn', purpose: '验证关闭' })).body.code, 'REGISTRATION_CLOSED')
    const validInvite = await admin.call('POST', '/projects/' + adminProject.body.project_id + '/invites', { capabilities: ['ANNOTATE'], expires_hours: 24, max_uses: 1 }); assert.equal(validInvite.status, 200)
    assert.equal((await pub.call('GET', '/public/invites/' + validInvite.body.token)).body.code, 'INVITES_CLOSED')
    await admin.call('PUT', '/admin/settings', { registration_enabled: true, invitation_enabled: true, maintenance: true })
    assert.equal((await admin.call('GET', '/admin/overview')).status, 200)
    assert.equal((await u1.client.call('GET', '/me')).status, 200)
    let maint = await u1.client.call('GET', '/projects/' + id + '/documents?limit=10'); assert.equal(maint.status, 503); assert.equal(maint.body.code, 'MAINTENANCE')
    assert.equal((await pub.call('POST', '/public/registrations', { login: L('apimaint'), display_name: '维护期注册', email: L('apimaint') + '@example.edu.cn', purpose: '维护期不应注册' })).status, 503)
    await admin.call('PUT', '/admin/settings', { maintenance: false, login_notice: '' })
    assert.equal((await u1.client.call('GET', '/projects/' + id + '/documents?limit=10')).status, 200)
    ok('系统设置：仅超管可改，注册/邀请开关与公告在公开接口生效；维护模式对普通账号返回 503 MAINTENANCE（含公开注册），管理员与 /me 保留，可关闭恢复')
    const runtime = await admin.call('GET', '/admin/runtime'); assert.equal(runtime.status, 200); assert.equal(runtime.body.database, true); assert.ok(runtime.body.memory.max_mb > 0); assert.equal(typeof runtime.body.disk.free_mb, 'number')
    const backups = await admin.call('GET', '/admin/backups'); assert.equal(backups.status, 200); assert.ok(['VERIFIED', 'MISSING', 'UNCONFIGURED', 'UNREADABLE'].includes(backups.body.latest.status)); assert.equal(backups.body.restore_drill, null); assert.ok(backups.body.integrity.length > 0)
    assert.equal((await u1.client.call('GET', '/admin/runtime')).status, 403); assert.equal((await u1.client.call('GET', '/admin/backups')).status, 403)
    const audit = await admin.call('GET', '/admin/audit?action=SPECIAL_ACCESS_VIEWED'); assert.ok(audit.body.items.length >= 1); assert.ok(audit.body.items[0].request_id)
    ok('运行状态/备份接口返回真实或明确未配置状态（无虚假数值），普通用户 403；管理审计含请求编号')
    const auditIds = await ctx.db.query("SELECT id FROM management_audit_events LIMIT 1")
    let frozen = false
    try { await ctx.db.query('UPDATE management_audit_events SET reason=$1 WHERE id=$2', ['tamper', auditIds.rows[0].id]) } catch (e) { frozen = /只允许追加|frozen_management_audit/.test(String(e)) }
    assert.equal(frozen, true, '管理审计只追加，不能 UPDATE')
    ok('管理审计记录不可修改（数据库触发器拒绝）')

    console.log('PASS M6-09B management api checks:', checks)
  })
})
