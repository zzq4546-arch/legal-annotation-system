// 专用运维终端调用。只有迁移身份能发码；设置码只返回一次，不进参数和审计。
import { createHash, randomBytes } from 'node:crypto'
import { userInfo } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import pg from 'pg'

const ACTIONS = ['create','reset','disable','enable','superadmin']

export async function manage(cfg, action, login, project) {
  if (!ACTIONS.includes(action) || !/^[a-z][a-z0-9_.-]{2,63}$/.test(login ?? '')
      || (project !== undefined && (action!=='create' || !project.trim() || project.length>120)))
    throw Error('请核对账号、项目和动作')
  const target = /^jdbc:postgresql:\/\/127\.0\.0\.1:(\d{1,5})\/(annotation_prod|annotation_rehearsal)$/.exec(cfg.LAS_JDBC)
  if (!target || !cfg.LAS_OWNER_PASSWORD) throw Error('请核对专用数据库和迁移凭据')
  const db = new pg.Client({host:'127.0.0.1', port:+target[1],database:target[2],
    user:'annotation_owner',password:cfg.LAS_OWNER_PASSWORD,connectionTimeoutMillis:4000})
  await db.connect()
  try {
    await db.query('BEGIN')
    // 账号管理命令串行；停用/移交仍保持既有负责人保护。
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('account-cli',0))")
    await db.query('LOCK TABLE project_members IN SHARE ROW EXCLUSIVE MODE')
    const {rows:[user]} = await db.query(action==='create'
      ? "INSERT INTO users(login,password_hash) VALUES ($1,'!') ON CONFLICT (login) DO NOTHING RETURNING id,enabled,system_role"
      : 'SELECT id,enabled,system_role,password_hash FROM users WHERE login=$1 FOR UPDATE',[login])
    if (!user) throw Error('账号不存在或状态不匹配')
    let code = null
    if (action === 'create') {
      if (user.enabled !== true) throw Error('账号不存在或状态不匹配')
      if (project) {
        await db.query(`WITH p AS (INSERT INTO projects(name) VALUES ($1) RETURNING id)
          INSERT INTO project_members(project_id,user_id,can_manage) SELECT id,$2,true FROM p`,[project,user.id])
      }
      await db.query('DELETE FROM account_codes WHERE user_id=$1',[user.id])
      code = randomBytes(32).toString('hex')
      await db.query("INSERT INTO account_codes VALUES ($1,$2,now()+interval '15 minutes')",
        [user.id,createHash('sha256').update(code).digest()])
    } else if (action === 'superadmin') {
      if (!user.enabled || user.password_hash === '!') throw Error('请先将账号激活并可正常登录')
      await db.query("UPDATE users SET system_role='SUPER_ADMIN' WHERE id=$1",[user.id])
    } else if (action === 'disable') {
      if (!user.enabled) throw Error('账号不存在或状态不匹配')
      if (user.system_role === 'SUPER_ADMIN') {
        const {rows:[count]} = await db.query("SELECT count(*)::int AS n FROM users WHERE system_role='SUPER_ADMIN' AND enabled AND password_hash<>'!' AND id<>$1",[user.id])
        if (count.n === 0) throw Error('请先指定另一位可用的超级管理员')
      }
      const sole = await db.query(`SELECT FROM project_members m WHERE m.user_id=$1 AND m.active AND m.can_manage
        AND NOT EXISTS (SELECT FROM project_members x JOIN users u ON x.user_id=u.id
          WHERE x.project_id=m.project_id AND x.user_id<>$1 AND x.active AND x.can_manage
          AND u.enabled AND u.password_hash<>'!')`,[user.id])
      if (sole.rowCount) throw Error('请先移交负责人')
      await db.query('UPDATE users SET enabled=false WHERE id=$1',[user.id])
      await db.query('DELETE FROM account_codes WHERE user_id=$1',[user.id])
    } else if (action === 'enable') {
      if (user.enabled) throw Error('账号不存在或状态不匹配')
      await db.query("UPDATE users SET enabled=true,password_hash='!' WHERE id=$1",[user.id])
      await db.query('DELETE FROM account_codes WHERE user_id=$1',[user.id])
      code = randomBytes(32).toString('hex')
      await db.query("INSERT INTO account_codes VALUES ($1,$2,now()+interval '15 minutes')",[user.id,createHash('sha256').update(code).digest()])
    } else { // reset
      if (!user.enabled) throw Error('账号不存在或状态不匹配')
      await db.query("UPDATE users SET password_hash='!' WHERE id=$1",[user.id])
      await db.query('DELETE FROM account_codes WHERE user_id=$1',[user.id])
      code = randomBytes(32).toString('hex')
      await db.query("INSERT INTO account_codes VALUES ($1,$2,now()+interval '15 minutes')",[user.id,createHash('sha256').update(code).digest()])
    }
    await db.query('INSERT INTO account_events(user_id,operator_name,action) VALUES ($1,$2,$3)',
      [user.id,userInfo().username,action])
    await db.query('COMMIT')
    return code
  } catch (err) {
    await db.query('ROLLBACK')
    throw err
  } finally { await db.end() }
}

if (resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    if (!process.stdout.isTTY || process.argv.length>5) throw Error()
    const action = process.argv[2]
    const code = await manage(process.env,...process.argv.slice(2))
    console.log(code ? '一次性设置码（15 分钟有效） '+code : action === 'disable' ? '已停用' : action === 'superadmin' ? '已指定超级管理员' : '操作已完成')
  } catch {
    console.error('操作未完成，请核对交互终端、动作、账号、负责人交接及数据库配置。')
    process.exitCode = 1
  }
}
