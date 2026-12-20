// M6-09B 第二轮：V23→V25 迁移兼容性专项对照。
// 只通过 lab() 复制已停止的 .local/m5-regression 合成种子库到新的 m5-run-* 目录后运行；
// 绝不连接开发库、主工作区数据库或任何真实数据库。lab() 的 finally 会停止并清理进程。
//
// 覆盖：
//   1. V23 迁移前结构化快照（业务表行数/内容指纹、账号、成员、项目）；
//   2. 在隔离副本中构造 V23 合成数据：多负责人、无合格负责人、过滤后唯一负责人、
//      历史 active=false 归档项目、多个项目、普通标注员、待激活/停用管理用户；
//   3. 通过 release.mjs 的 migrate() 执行最新迁移，核对 V24 和 V25 的兼容性；
//   4. 逐项对照业务内容零改写、账号/成员不变、owner/created_by/审计、active/status/CHECK、
//      /me 可见性与只读语义、无 code 旧 INSERT 路径、显式 code 不被覆盖、重复 migrate 无变更。
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import pg from 'pg'
import { lab } from './lab.mjs'
import { migrate } from '../release.mjs'

const quote = name => '"' + name.replaceAll('"', '""') + '"'
const SPECIAL_TABLES = new Set(['flyway_schema_history', 'users', 'projects', 'project_members'])
const V24_NEW_TABLES = ['invites', 'management_audit_events', 'notifications', 'project_creator_requests',
  'registration_requests', 'special_access_requests', 'system_settings', 'user_import_plans']
const V26_NEW_TABLES = ['example_recipients', 'personal_documents', 'personal_document_versions', 'practice_topic_reviews']
const LATEST_VERSION = '27'
const addedColumns = {
  examples: ['frozen_roster', 'topics', 'followup_of', 'starter_graph'],
  example_answers: ['personal_document_id', 'personal_revision'],
}
const KEY_TABLES = ['documents', 'document_versions', 'drafts', 'submissions', 'reviews', 'review_decisions',
  'final_results', 'historical_samples', 'archive_jobs', 'file_downloads', 'classes', 'enrollments',
  'examples', 'example_answers', 'practice_attempts', 'practice_messages', 'work_items', 'audit_events']
// 与 V25 完全相同的边界表达式：Flyway installed_on（timestamp，无时区）+ execution_time 毫秒 + 1 秒余量。
const BOUNDARY_SQL = `(SELECT installed_on + execution_time * interval '1 millisecond' + interval '1 second'
  FROM flyway_schema_history WHERE version='24' AND success)`

async function tableNames(db) {
  return (await db.query(`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`))
    .rows.map(r => r.tablename)
}
async function fingerprint(db, table, ignored = []) {
  const { rows: [r] } = await db.query(`
    SELECT count(*)::int AS n, coalesce(md5(string_agg(h, '' ORDER BY h)), '') AS digest
    FROM (SELECT md5((to_jsonb(x) - $1::text[])::text) AS h FROM public.${quote(table)} AS x) AS rows_hashed`, [ignored])
  return r
}
async function snapshotBusiness(db, tables) {
  const out = {}
  for (const t of tables) out[t] = await fingerprint(db, t, addedColumns[t])
  return out
}
async function snapshotAll(db) {
  const tables = await tableNames(db)
  const out = {}
  for (const t of tables) out[t] = await fingerprint(db, t)
  return out
}
async function expectCheckViolation(db, sql, params, label) {
  await db.query('BEGIN')
  let error = null
  try {
    await db.query(sql, params)
  } catch (e) {
    error = e
  }
  await db.query('ROLLBACK')
  assert.ok(error, label + ' 应被 CHECK 约束拒绝')
  assert.equal(error.code, '23514', label + ' 应为 CHECK 违反（实际 ' + error.code + '）')
  assert.match(String(error.constraint ?? '') + ' ' + error.message, /projects_active_status_consistent/)
}
const CODE_RE = /^[A-Z0-9][A-Z0-9_-]{2,31}$/

// 可选的两阶段边界验证：需要一个仍只有 V24（构建于 V25 之前）的 API jar。
// 由 LAS_V24_ONLY_JAR 指定，缺省取 worktree 内 .local/v24-only-api.jar（不入 Git 的本地构建物）。
function migrateWithJar(jarPath, cfg) {
  const r = spawnSync('java', ['-jar', jarPath, 'migrate'], {
    cwd: resolve(import.meta.dirname, '../../api'),
    env: { ...process.env, LAS_JDBC: cfg.LAS_JDBC, LAS_OWNER_PASSWORD: cfg.LAS_OWNER_PASSWORD },
    stdio: 'inherit', windowsHide: true,
  })
  if (r.status !== 0) throw new Error('V24-only jar migrate 失败：' + jarPath)
}

async function boundaryCheck(jarPath) {
  const log = (...a) => console.log(...a)
  log('\n########## 两阶段边界验证：V24-only → 插入 post-V24 新项目 → 当前 jar 只应用 V25 ##########')
  await lab(async ({ db, secrets, port }) => {
    const cfg = { LAS_JDBC: 'jdbc:postgresql://127.0.0.1:' + port + '/annotation_rehearsal', LAS_OWNER_PASSWORD: secrets.owner }
    const users = (await db.query(`SELECT id, login FROM users ORDER BY login`)).rows
    const uid = Object.fromEntries(users.map(u => [u.login, u.id]))

    // V23：先造一个多负责人历史项目，确保两阶段里的 V25 确实改动了历史项目（不是空跑）。
    const { rows: [legacyMulti] } = await db.query(`INSERT INTO projects(name, active) VALUES ('两阶段：历史多负责人', true) RETURNING id`)
    for (const [login, manage, annotate] of [['annotator_a', true, true], ['annotator_b', true, false], ['outsider', false, true]]) {
      await db.query(`INSERT INTO project_members(project_id,user_id,active,can_manage,can_annotate)
        VALUES ($1,$2,true,$3,$4)`, [legacyMulti.id, uid[login], manage, annotate])
    }
    const legacyBefore = (await db.query(`SELECT id FROM projects ORDER BY id`)).rows.map(r => r.id)

    // 阶段 1：只应用 V24。
    migrateWithJar(jarPath, cfg)
    assert.equal((await db.query(`SELECT version FROM runtime_schema`)).rows[0].version, '24')
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM flyway_schema_history WHERE version='25'`)).rows[0].n, 0)
    const after24 = (await db.query(`SELECT id, owner_id, created_by, active, status, code FROM projects WHERE id=$1`, [legacyMulti.id])).rows[0]
    assert.notEqual(after24.owner_id, null, 'V24 对多负责人历史项目按 UUID 最小回填了 owner')
    assert.notEqual(after24.created_by, null, 'V24 对多负责人历史项目按 UUID 最小回填了 created_by')

    // 仍在阶段 1：模拟 V24 之后应用新建的项目，带 app 写入的 owner_id/created_by。
    const ownerId = uid.reviewer
    const creatorId = uid.manager
    const { rows: [postActive] } = await db.query(`
      INSERT INTO projects(name, active, code, status, owner_id, created_by)
      VALUES ('两阶段：V24之后新建（active）', true, 'POST-V24-ACTIVE', 'DRAFT', $1, $2)
      RETURNING id, code, status, active, owner_id, created_by, created_at`, [ownerId, creatorId])
    // 两个合格 can_manage 成员：如果 V25 错把新项目当历史项目，owner/created_by 会被置 NULL。
    await db.query(`INSERT INTO project_members(project_id,user_id,active,can_manage,can_annotate,can_review)
      VALUES ($1,$2,true,true,false,true)`, [postActive.id, ownerId])
    await db.query(`INSERT INTO project_members(project_id,user_id,active,can_manage,can_annotate,can_review)
      VALUES ($1,$2,true,true,true,false)`, [postActive.id, uid.annotator_a])
    const { rows: [postDeleted] } = await db.query(`
      INSERT INTO projects(name, active, code, status, owner_id, created_by)
      VALUES ('两阶段：V24之后已删除（DELETED）', false, 'POST-V24-DELETED', 'DELETED', $1, $2)
      RETURNING id, code, status, active, owner_id, created_by, created_at`, [creatorId, creatorId])
    const postIds = [postActive.id, postDeleted.id]
    const postSelect = `SELECT id, name, code, status, active, owner_id, created_by, created_at
      FROM projects WHERE id = ANY($1::uuid[]) ORDER BY id`
    const postBefore25 = (await db.query(postSelect, [postIds])).rows

    const timing = (await db.query(`
      SELECT installed_on::text AS installed_on, execution_time,
             (installed_on + execution_time * interval '1 millisecond' + interval '1 second')::text AS boundary,
             (SELECT count(*)::int FROM projects p WHERE p.created_at <= flyway_schema_history.installed_on) AS naive_matches,
             (SELECT count(*)::int FROM projects p WHERE p.created_at <= installed_on + execution_time * interval '1 millisecond' + interval '1 second') AS inside_boundary_count
      FROM flyway_schema_history WHERE version='24' AND success`)).rows[0]
    log(`阶段 1（V24-only）：installed_on=${timing.installed_on}，execution_time=${timing.execution_time}ms；` +
      `直接 <= installed_on 命中 ${timing.naive_matches}；<=（installed_on+execution_time+1s）时间窗内 ${timing.inside_boundary_count} 个项目（含 post-V24 新项目）`)
    assert.equal(timing.naive_matches, 0, 'V24 后的真实计时下 created_at <= installed_on 选不中任何历史项目')
    assert.ok(timing.inside_boundary_count > legacyBefore.length, 'post-V24 新项目位于 +1s 时间窗内 → 不能只按时间判定')

    // 阶段 2：当前 jar 应用 V25 和后续迁移。
    migrate(cfg)
    assert.equal((await db.query(`SELECT version FROM runtime_schema`)).rows[0].version, LATEST_VERSION)
    const audits = (await db.query(`
      SELECT actor_login, action, object_type, object_id, project_id, details
      FROM management_audit_events ORDER BY project_id`)).rows
    assert.equal(audits.length, legacyBefore.length, 'V25 只为历史项目写审计')
    for (const id of postIds) {
      assert.ok(!audits.some(a => a.project_id === id), 'post-V24 新项目没有 LEGACY 审计')
    }
    const lm = (await db.query(`SELECT owner_id, created_by, active, status FROM projects WHERE id=$1`, [legacyMulti.id])).rows[0]
    const lmAudit = audits.find(a => a.project_id === legacyMulti.id)
    assert.equal(lm.owner_id, null); assert.equal(lm.created_by, null); assert.equal(lm.active, true); assert.equal(lm.status, 'IN_PROGRESS')
    assert.equal(lmAudit.action, 'LEGACY_OWNER_UNRESOLVED'); assert.equal(lmAudit.details.count, 2)
    assert.equal(lmAudit.details.previous_owner, after24.owner_id)

    const postAfter25 = (await db.query(postSelect, [postIds])).rows
    assert.deepEqual(postAfter25, postBefore25, 'post-V24 新项目的 owner_id/created_by/active/status/code/created_at 完全不被 V25 改写')
    const a = postAfter25.find(p => p.id === postActive.id)
    assert.equal(a.owner_id, ownerId); assert.equal(a.created_by, creatorId); assert.equal(a.active, true); assert.equal(a.status, 'DRAFT')
    const d = postAfter25.find(p => p.id === postDeleted.id)
    assert.equal(d.owner_id, creatorId); assert.equal(d.created_by, creatorId); assert.equal(d.active, false); assert.equal(d.status, 'DELETED')

    const scoped = (await db.query(`
      SELECT id FROM projects
      WHERE created_at <= ${BOUNDARY_SQL}
        AND upper(code) = 'LEGACY-' || upper(substr(replace(id::text, '-', ''), 1, 8))
      ORDER BY id`)).rows.map(r => r.id)
    assert.deepEqual(scoped, legacyBefore.slice().sort(), 'V25 历史范围只含历史项目；post-V24 新项目即使处于时间窗内也因 code 非 LEGACY 回填特征被排除')
    log(`阶段 2（当前 jar V25 至 V27）：历史多负责人项目 owner ${after24.owner_id}→NULL、created_by ${after24.created_by}→NULL，审计 LEGACY_OWNER_UNRESOLVED count=2；` +
      `post-V24 两个新项目全部字段保持不变（active 项目 owner=${a.owner_id} created_by=${a.created_by} active=${a.active} status=${a.status}；` +
      `DELETED 项目 active=${d.active} status=${d.status}）；V25 审计 ${audits.length} 条仅覆盖历史 ${legacyBefore.length} 个项目`)
    log('两阶段边界验证：PASS')
  })
}

await lab(async ({ db, secrets, port }) => {
  const cfg = { LAS_JDBC: 'jdbc:postgresql://127.0.0.1:' + port + '/annotation_rehearsal', LAS_OWNER_PASSWORD: secrets.owner }
  const log = (...a) => console.log(...a)

  // ---------- 0. 确认起点是 V23 合成种子 ----------
  const fwBefore = (await db.query(`SELECT version, success FROM flyway_schema_history ORDER BY installed_rank`)).rows
  assert.equal(fwBefore.at(-1).version, '23')
  assert.equal(fwBefore.at(-1).success, true)
  assert.equal((await db.query(`SELECT version FROM runtime_schema`)).rows[0].version, '23')
  const tablesBeforeAll = await tableNames(db)
  log('起点：Flyway 23 个成功迁移，runtime_schema=23，public 表（含 flyway_schema_history）', tablesBeforeAll.length, '张')

  // ---------- 1. 在 V23 隔离副本内构造合成边界数据 ----------
  const syntheticUsers = (await db.query(`
    INSERT INTO users(login, password_hash, enabled) VALUES
      ('legacy_pending_mgr', '!', true),
      ('legacy_disabled_mgr', 'disabled-placeholder-not-a-login-hash', false)
    RETURNING id, login`)).rows
  const userBefore = (await db.query(`
    SELECT id, login, enabled, auth_version, md5(password_hash) AS password_digest,
           (password_hash = '!') AS pending
    FROM users ORDER BY login`)).rows
  assert.equal(userBefore.length, 7, '种子 5 个账号 + 2 个合成账号')
  const userByLogin = new Map(userBefore.map(u => [u.login, u]))
  const userId = login => userByLogin.get(login).id

  const { rows: [pMulti] } = await db.query(`INSERT INTO projects(name, active) VALUES ('合成：历史多负责人项目', true) RETURNING id`)
  const { rows: [pZero] } = await db.query(`INSERT INTO projects(name, active) VALUES ('合成：历史无合格负责人项目', true) RETURNING id`)
  const { rows: [pOne] } = await db.query(`INSERT INTO projects(name, active) VALUES ('合成：历史过滤后唯一负责人项目', true) RETURNING id`)
  const { rows: [pArchived] } = await db.query(`INSERT INTO projects(name, active) VALUES ('合成：历史归档项目（active=false）', false) RETURNING id`)

  const addMember = (projectId, login, caps = {}) => db.query(`
    INSERT INTO project_members(project_id, user_id, active, can_manage, can_annotate, can_review)
    VALUES ($1, $2, $3, $4, $5, $6)`, [projectId, userId(login), caps.active ?? true,
      caps.manage ?? false, caps.annotate ?? false, caps.review ?? false])

  // 多 can_manage（都合格）：2 个候选 → owner NULL；can_manage 2 人 → created_by NULL。另含一个普通标注员。
  await addMember(pMulti.id, 'annotator_a', { manage: true, annotate: true })
  await addMember(pMulti.id, 'annotator_b', { manage: true, review: true })
  await addMember(pMulti.id, 'outsider', { annotate: true })
  // 0 个合格候选：待激活账号(enabled, password_hash='!')、停用账号(enabled=false) 的 can_manage 成员，
  // 以及成员已失效(active=false)的 can_manage 成员，均不得成为负责人；另有普通标注员。
  await addMember(pZero.id, 'legacy_pending_mgr', { manage: true })
  await addMember(pZero.id, 'legacy_disabled_mgr', { manage: true })
  await addMember(pZero.id, 'annotator_a', { active: false, manage: true })
  await addMember(pZero.id, 'outsider', { annotate: true })
  // 过滤后恰好 1 个合格候选：annotator_b；另一个 can_manage 成员 active=false 不合格。
  // 所以 owner=annotator_b，但 can_manage 有 2 人 → created_by NULL。
  await addMember(pOne.id, 'annotator_b', { manage: true, annotate: true })
  await addMember(pOne.id, 'annotator_a', { active: false, manage: true })
  await addMember(pOne.id, 'outsider', { annotate: true })
  // 历史 active=false + 唯一合格负责人 reviewer + 一个普通成员 annotator_b。
  await addMember(pArchived.id, 'reviewer', { manage: true, review: true })
  await addMember(pArchived.id, 'annotator_b', { annotate: true })

  const syntheticProjectIds = [pMulti.id, pZero.id, pOne.id, pArchived.id]
  const legacyNames = new Map([[pMulti.id, '历史多负责人项目'], [pZero.id, '历史无合格负责人项目'],
    [pOne.id, '历史过滤后唯一负责人项目'], [pArchived.id, '历史归档项目']])

  // 普通标注员 / 管理用户确实存在（种子内）。
  assert.equal(userByLogin.get('outsider').enabled, true)
  assert.equal(userByLogin.get('manager').enabled, true)
  assert.equal(userByLogin.get('annotator_a').enabled, true)

  // ---------- 2. 迁移前结构化快照 ----------
  const projectsBefore = (await db.query(`SELECT id, name, active FROM projects ORDER BY id`)).rows
  const membersBefore = (await db.query(`
    SELECT project_id, user_id, active, can_manage, can_annotate, can_review, can_export, can_teach, can_publish_examples
    FROM project_members ORDER BY project_id, user_id`)).rows
  const businessTables = tablesBeforeAll.filter(t => !SPECIAL_TABLES.has(t))
  const businessBefore = await snapshotBusiness(db, businessTables)
  const businessTotalBefore = Object.values(businessBefore).reduce((n, r) => n + r.n, 0)
  for (const t of KEY_TABLES) assert.ok(businessBefore[t]?.n > 0, '种子应实际包含 ' + t + ' 业务数据')
  log('V23 业务表（不含 users/projects/project_members/flyway）', businessTables.length, '张，合计', businessTotalBefore, '行')
  log('关键计数：' + KEY_TABLES.map(t => t + '=' + businessBefore[t].n).join(', '))

  // 迁移前 /me 等价查询：历史归档项目 active=false，被隐藏。
  const preMe = `SELECT p.id, p.name FROM project_members m JOIN projects p ON p.id=m.project_id
    WHERE m.user_id=$1 AND m.active AND p.active ORDER BY p.name, p.id`
  const archivedHiddenBefore = !(await db.query(preMe, [userId('reviewer')])).rows.some(r => r.id === pArchived.id)
  assert.equal(archivedHiddenBefore, true, 'V23 中 active=false 项目对 /me 不可见')

  // ---------- 3. 真实 Flyway 迁移到最新（V24 至 V27） ----------
  log('\n执行 migrate()：V23 → 最新 …')
  migrate(cfg)

  const fwAfter = (await db.query(`
    SELECT version, installed_on::text AS installed_on, execution_time, success
    FROM flyway_schema_history ORDER BY installed_rank`)).rows
  assert.equal(fwAfter.at(-1).version, LATEST_VERSION)
  assert.equal(fwAfter.at(-1).success, true)
  for (const v of ['24', '25', '26', '27']) assert.ok(fwAfter.some(r => r.version === v && r.success), '已应用 V' + v)
  assert.equal((await db.query(`SELECT version FROM runtime_schema`)).rows[0].version, LATEST_VERSION)
  const tablesAfterAll = await tableNames(db)
  const tablesExcludingFlyway = tablesAfterAll.filter(t => t !== 'flyway_schema_history')
  assert.equal(tablesExcludingFlyway.length, 52, 'V26 增加 4 张业务表')
  assert.deepEqual(tablesAfterAll.filter(t => !tablesBeforeAll.includes(t)).sort(), [...V24_NEW_TABLES, ...V26_NEW_TABLES].sort(), 'V24 与 V26 新增表集合')
  assert.deepEqual(tablesBeforeAll.filter(t => !tablesAfterAll.includes(t)), [], '没有表被删除')
  log('迁移后：已应用 V24 至 V27；runtime_schema=27；public 表（不含 flyway_schema_history）', tablesExcludingFlyway.length, '张')

  // ---------- 4. 历史边界取证 + 业务表零改写 ----------
  const timing = (await db.query(`
    SELECT installed_on::text AS installed_on, execution_time,
           (installed_on + execution_time * interval '1 millisecond' + interval '1 second')::text AS boundary,
           (SELECT count(*)::int FROM projects p WHERE p.created_at <= flyway_schema_history.installed_on) AS naive_matches,
           (SELECT min(p.created_at)::text FROM projects p) AS earliest_created_at,
           (SELECT max(p.created_at)::text FROM projects p) AS latest_created_at
    FROM flyway_schema_history WHERE version='24' AND success`)).rows[0]
  const legacyCount = projectsBefore.length
  log(`V24 计时实测：installed_on=${timing.installed_on}，execution_time=${timing.execution_time}ms，历史项目 created_at=${timing.earliest_created_at}` +
    `（直接 <= installed_on 命中 ${timing.naive_matches}/${legacyCount}）；采用边界=${timing.boundary}（+1s 余量）`)
  const scopedIds = (await db.query(`
    SELECT id FROM projects
    WHERE created_at <= ${BOUNDARY_SQL}
      AND upper(code) = 'LEGACY-' || upper(substr(replace(id::text, '-', ''), 1, 8))
    ORDER BY id`)).rows.map(r => r.id)
  assert.deepEqual(scopedIds, projectsBefore.map(p => p.id).sort(), 'V25 历史项目范围 = 迁移前全部项目，且不含之后的任何新项目')
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM projects WHERE created_at > ${BOUNDARY_SQL}`)).rows[0].n, 0)

  const businessAfter = await snapshotBusiness(db, businessTables)
  for (const t of businessTables) {
    assert.equal(businessAfter[t].n, businessBefore[t].n, t + ' 行数不变')
    assert.equal(businessAfter[t].digest, businessBefore[t].digest, t + ' 整表内容哈希不变')
  }
  assert.ok(tablesExcludingFlyway.length - businessTables.length - 3 === V24_NEW_TABLES.length + V26_NEW_TABLES.length)
  log(`业务表对照：${businessTables.length} 张表行数与内容指纹旧列迁移前后完全一致（合计 ${businessTotalBefore} 行）；V24 新增 ${V24_NEW_TABLES.length} 张空表，V25 未新增表`)

  // ---------- 5. 成员关系、账号 ID 与角色权限不变 ----------
  const membersAfter = (await db.query(`
    SELECT project_id, user_id, active, can_manage, can_annotate, can_review, can_export, can_teach, can_publish_examples
    FROM project_members ORDER BY project_id, user_id`)).rows
  assert.deepEqual(membersAfter, membersBefore, 'project_members 所有行/权限完全不变')

  const usersAfter = (await db.query(`
    SELECT id, login, enabled, auth_version, md5(password_hash) AS password_digest, (password_hash = '!') AS pending,
           system_role, can_create_projects, display_name, email, school, college, team
    FROM users ORDER BY login`)).rows
  assert.equal(usersAfter.length, userBefore.length)
  let adminGranted = 0
  for (const u of usersAfter) {
    const b = userBefore.find(x => x.id === u.id)
    assert.ok(b, '账号 id 不变且无新增账号')
    assert.equal(u.login, b.login); assert.equal(u.enabled, b.enabled); assert.equal(u.auth_version, b.auth_version)
    assert.equal(u.password_digest, b.password_digest); assert.equal(u.pending, b.pending)
    assert.equal(u.system_role, 'USER', '任何账号（含原管理用户 manager）都不应被升级为 ADMIN/SUPER_ADMIN')
    assert.equal(u.can_create_projects, false)
    assert.equal(u.display_name, u.login)
    if (u.system_role === 'ADMIN' || u.system_role === 'SUPER_ADMIN') adminGranted++
  }
  assert.equal(adminGranted, 0)
  log(`账号对照：${usersAfter.length} 个账号 id/login/enabled/auth_version/password_hash 摘要完全不变；system_role 全为 USER，can_create_projects 全为 false（无 ADMIN/SUPER_ADMIN）`)
  log(`成员关系对照：${membersBefore.length} 条 project_members 全部字段完全不变`)

  // ---------- 6. 项目 owner / created_by / status / active / 审计 ----------
  const projectsAfter = (await db.query(`
    SELECT id, name, active, status, code, owner_id, created_by, archived_at, created_at,
           (created_at <= ${BOUNDARY_SQL}) AS inside_boundary
    FROM projects ORDER BY id`)).rows
  assert.equal(projectsAfter.length, projectsBefore.length, '迁移后、插入新项目前只有历史项目')
  const byId = new Map(projectsAfter.map(p => [p.id, p]))
  const userById = new Map(userBefore.map(u => [u.id, u]))
  const projectMembers = pid => membersBefore.filter(m => m.project_id === pid)
  const qualification = pid => {
    const all = projectMembers(pid)
    const qualified = all.filter(m => m.active && m.can_manage && userById.get(m.user_id).enabled && !userById.get(m.user_id).pending)
      .map(m => m.user_id).sort()
    const managers = all.filter(m => m.can_manage).map(m => m.user_id).sort()
    const v24Owner = all.filter(m => m.active && m.can_manage && userById.get(m.user_id).enabled)
      .map(m => m.user_id).sort()[0] ?? null
    return { qualified, managers, v24Owner }
  }
  const audits = (await db.query(`
    SELECT actor_id, actor_login, action, object_type, object_id, project_id, result, reason, details
    FROM management_audit_events WHERE object_type='project' ORDER BY project_id`)).rows
  assert.equal(audits.length, projectsBefore.length, '每个历史项目恰好一条 V25 系统审计')
  assert.equal(new Set(audits.map(a => a.project_id)).size, projectsBefore.length)
  let resolved = 0; let unresolved = 0; let createdByCleared = 0; let ownerCleared = 0
  for (const b of projectsBefore) {
    const a = byId.get(b.id)
    assert.ok(a, '历史项目仍存在：' + b.id)
    assert.equal(a.name, b.name)
    assert.equal(a.inside_boundary, true)
    const { qualified, managers, v24Owner } = qualification(b.id)
    const expectedOwner = qualified.length === 1 ? qualified[0] : null
    const expectedCreatedBy = managers.length === 1 ? managers[0] : null
    assert.equal(a.active, true, '所有历史项目迁移后 active=true（V23 无 DELETED）')
    assert.equal(a.status, b.active ? 'IN_PROGRESS' : 'ARCHIVED', '历史 active 语义映射到 status')
    assert.equal(a.archived_at !== null, !b.active, '仅历史 active=false → ARCHIVED 有 archived_at')
    assert.equal(a.code, 'LEGACY-' + b.id.replaceAll('-', '').slice(0, 8), 'V24 回填 code 原样保留')
    assert.equal(a.owner_id, expectedOwner, 'owner 唯一合格候选才保留，否则 NULL：' + b.name)
    assert.equal(a.created_by, expectedCreatedBy, 'created_by 仅 can_manage 恰好 1 人时保留，否则 NULL：' + b.name)

    const audit = audits.find(x => x.project_id === b.id)
    assert.ok(audit, '存在审计：' + b.name)
    assert.equal(audit.actor_id, null); assert.equal(audit.actor_login, 'system')
    assert.equal(audit.object_type, 'project'); assert.equal(audit.object_id, b.id)
    assert.equal(audit.result, 'SUCCESS')
    assert.ok(typeof audit.reason === 'string' && audit.reason.length > 0, 'reason 可读非空')
    assert.ok(audit.details && typeof audit.details === 'object' && !Array.isArray(audit.details), 'details 为 jsonb object')
    assert.equal(audit.action, qualified.length === 1 ? 'LEGACY_OWNER_RESOLVED' : 'LEGACY_OWNER_UNRESOLVED')
    assert.equal(audit.details.count, qualified.length)
    assert.deepEqual(audit.details.candidates, qualified, '审计 candidates = 合格候选集合')
    assert.equal(audit.details.previous_owner, v24Owner, '审计 previous_owner = V24 回填的随意选择结果')
    assert.equal(audit.details.owner, expectedOwner)
    assert.equal(audit.details.can_manage_count, managers.length)
    assert.equal(audit.details.previous_created_by, managers[0] ?? null, '审计 previous_created_by = V24 的 created_by 选择')
    assert.equal(audit.details.created_by, expectedCreatedBy)
    assert.ok(typeof audit.details.rule === 'string' && audit.details.rule.includes("password_hash <> '!'"))
    assert.ok(typeof audit.details.created_by_rule === 'string' && audit.details.created_by_rule.length > 0)
    if (qualified.length === 1) resolved++; else unresolved++
    if (v24Owner !== null && expectedOwner === null) ownerCleared++
    if ((managers[0] ?? null) !== null && expectedCreatedBy === null) createdByCleared++
  }
  assert.equal(resolved + unresolved, legacyCount)
  assert.equal(resolved, 4); assert.equal(unresolved, 2); assert.equal(ownerCleared, 2); assert.equal(createdByCleared, 3)
  log(`owner 规则：${legacyCount} 个历史项目 → RESOLVED ${resolved}、UNRESOLVED ${unresolved}；其中 V24 曾非空 owner 被清空 ${ownerCleared} 个、created_by 被清空 ${createdByCleared} 个`)
  log('审计样例（details）：')
  for (const pid of [pMulti.id, pZero.id, pOne.id, pArchived.id]) {
    const a = audits.find(x => x.project_id === pid)
    const d = a.details
    log(`  - ${legacyNames.get(pid)}: action=${a.action} count=${d.count} candidates=${JSON.stringify(d.candidates)} previous_owner=${d.previous_owner} owner=${d.owner} previous_created_by=${d.previous_created_by} can_manage_count=${d.can_manage_count} created_by=${d.created_by}`)
    log(`    reason=${a.reason}`)
  }

  // 历史归档项目：active=false→true、status=ARCHIVED、/me 可查；只读语义对照源码。
  const archivedAfter = byId.get(pArchived.id)
  assert.equal(archivedAfter.active, true)
  assert.equal(archivedAfter.status, 'ARCHIVED')
  const postMe = `SELECT p.id, p.name, p.status, m.can_manage, m.active AS member_active
    FROM project_members m JOIN projects p ON p.id=m.project_id
    WHERE m.user_id=$1 AND m.active AND p.active AND p.status <> 'DELETED' ORDER BY p.name, p.id`
  const visibleReviewerAfter = (await db.query(postMe, [userId('reviewer')])).rows
  const archivedMe = visibleReviewerAfter.find(r => r.id === pArchived.id)
  assert.ok(archivedMe && archivedMe.status === 'ARCHIVED', '历史归档项目对 /me 可见（只读）')
  assert.ok(!visibleReviewerAfter.some(r => ['DELETED'].includes(r.status)))
  const accessSource = readFileSync(resolve(import.meta.dirname,
    '../../api/src/main/java/org/legalannotation/project/ProjectAccess.java'), 'utf8')
  assert.match(accessSource, /"ARCHIVED"\.equals\(projectStatus\)/)
  assert.match(accessSource, /"DELETED"\.equals\(status\) \|\| "ARCHIVED"\.equals\(status\) \|\| "COMPLETED"\.equals\(status\)[\s\S]{0,160}PROJECT_READ_ONLY/)
  log('历史归档：active=false→true，status=ARCHIVED，archived_at 非空；reviewer 的 /me 结果包含该项目；ProjectAccess 只读/writer 拒绝分支包含 ARCHIVED（源码断言，未启动 HTTP 服务）')

  // ---------- 7. active/status CHECK 约束生效 ----------
  const constraint = (await db.query(`
    SELECT conname, convalidated, pg_get_constraintdef(oid) AS def
    FROM pg_constraint WHERE conrelid='projects'::regclass AND conname='projects_active_status_consistent'`)).rows
  assert.equal(constraint.length, 1)
  assert.equal(constraint[0].convalidated, true)
  assert.match(constraint[0].def, /active/)
  assert.match(constraint[0].def, /DELETED/)
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM projects WHERE active IS DISTINCT FROM (status <> 'DELETED')`)).rows[0].n, 0)
  await expectCheckViolation(db, `UPDATE projects SET status='DELETED' WHERE id=$1`, [pArchived.id], '仅改 status=DELETED 而 active 仍 true')
  await expectCheckViolation(db, `UPDATE projects SET active=false WHERE id=$1`, [pArchived.id], '仅改 active=false 而 status 非 DELETED')
  await db.query('BEGIN')
  try {
    await db.query(`UPDATE projects SET status='DELETED', active=false WHERE id=$1`, [pArchived.id])
    const del = (await db.query(`SELECT active, status FROM projects WHERE id=$1`, [pArchived.id])).rows[0]
    assert.equal(del.active, false); assert.equal(del.status, 'DELETED')
  } finally { await db.query('ROLLBACK') }
  assert.equal((await db.query(`SELECT active, status FROM projects WHERE id=$1`, [pArchived.id])).rows[0].active, true)
  log('CHECK projects_active_status_consistent 已生效且 validated：只改 status=DELETED 或只改 active=false 均被 23514 拒绝；status=DELETED,active=false 合法（事务内验证后回滚）')
  // 现有代码状态机（Accounts.current、ProjectAccess、AdminProjectsController.create/start/pause/complete/archive/restore/delete）均满足该约束：
  // create 给 active=true,status='DRAFT'；非 DELETED 的状态转换不改 active(保持 true)；delete 同时设 status='DELETED',active=false。

  const trigger = (await db.query(`
    SELECT tgname, tgenabled FROM pg_trigger
    WHERE tgrelid='projects'::regclass AND tgname='projects_fill_missing_code'`)).rows
  assert.equal(trigger.length, 1); assert.equal(trigger[0].tgenabled, 'O')

  // ---------- 8. 通过 annotation_app 身份实际执行旧 INSERT 路径（无 code） ----------
  const app = new pg.Client({ host: '127.0.0.1', port, database: 'annotation_rehearsal',
    user: 'annotation_app', password: secrets.app })
  await app.connect()
  const newProjectIds = []
  let generatedCode = null
  try {
    assert.equal((await app.query(`SELECT current_user`)).rows[0].current_user, 'annotation_app')
    const oldPath = (await app.query(`INSERT INTO projects(name) VALUES ('旧路径回归') RETURNING id, code, status, active, owner_id, created_by`)).rows[0]
    newProjectIds.push(oldPath.id)
    assert.match(oldPath.code, CODE_RE, '无 code 旧路径生成 code 格式合法')
    assert.equal(oldPath.code, 'P' + oldPath.id.replaceAll('-', '').slice(0, 12).toUpperCase())
    assert.equal(oldPath.status, 'IN_PROGRESS'); assert.equal(oldPath.active, true)
    assert.equal(oldPath.owner_id, null); assert.equal(oldPath.created_by, null)
    generatedCode = oldPath.code
    log(`旧 INSERT 路径（annotation_app）：INSERT INTO projects(name) VALUES ('旧路径回归') → id=${oldPath.id} code=${oldPath.code} status=${oldPath.status} active=${oldPath.active}`)

    const forcedId = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'
    const forced = (await app.query(`INSERT INTO projects(id,name) VALUES ($1,'旧路径回归-指定id') RETURNING id,code,status,active`,
      [forcedId])).rows[0]
    newProjectIds.push(forced.id)
    assert.equal(forced.id, forcedId)
    assert.equal(forced.code, 'P' + forcedId.replaceAll('-', '').slice(0, 12).toUpperCase())
    assert.match(forced.code, CODE_RE)

    const blank = (await app.query(`INSERT INTO projects(name,code) VALUES ('旧路径空白编号','   ') RETURNING id,code,status,active`)).rows[0]
    newProjectIds.push(blank.id)
    assert.match(blank.code, CODE_RE, '空白 code 也会生成合法编号')

    const explicit = (await app.query(`INSERT INTO projects(name,code) VALUES ('显式编号不变','KEEP-EXPLICIT-01') RETURNING id,code`)).rows[0]
    newProjectIds.push(explicit.id)
    assert.equal(explicit.code, 'KEEP-EXPLICIT-01', '显式非空 code 不被覆盖')

    // 冲突回退：先占住按 id 前 12 位应生成的编号，再以该 id 无 code 插入，应自动加长前缀保持唯一。
    const collisionId = '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b'
    const wouldBe = 'P' + collisionId.replaceAll('-', '').slice(0, 12).toUpperCase()
    const occupied = (await app.query(`INSERT INTO projects(name,code) VALUES ('编号冲突预占',$1) RETURNING id,code`, [wouldBe])).rows[0]
    newProjectIds.push(occupied.id)
    assert.equal(occupied.code, wouldBe)
    const collisionFallback = (await app.query(`INSERT INTO projects(id,name) VALUES ($1,'编号冲突回退') RETURNING id,code`, [collisionId])).rows[0]
    newProjectIds.push(collisionFallback.id)
    assert.notEqual(collisionFallback.code, wouldBe)
    assert.ok(collisionFallback.code.startsWith(wouldBe) && collisionFallback.code.length === wouldBe.length + 1,
      '候选被占用时按 id 继续取下一 hex 位加长，保持确定性且唯一')
    assert.match(collisionFallback.code, CODE_RE)
    log(`旧路径矩阵：仅 name、指定 id+name、空白 code 均生成合法 code；显式 code 保持 KEEP-EXPLICIT-01；编号冲突回退 ${wouldBe} → ${collisionFallback.code}`)
  } finally { await app.end() }
  let insideTimeWindowWithoutLegacyCode = 0
  for (const id of newProjectIds) {
    const r = (await db.query(`SELECT code, (created_at <= ${BOUNDARY_SQL}) AS legacy_time,
      (upper(code) = 'LEGACY-' || upper(substr(replace(id::text,'-',''),1,8))) AS legacy_code
      FROM projects WHERE id=$1`, [id])).rows[0]
    // +1 秒余量是为时间边界留的缓冲；紧接迁移后的新项目仍可能落在时间窗内。
    // 真正的历史判定是「时间窗 AND V24 LEGACY-<id前8位> 回填特征」双重条件，新项目不满足 code 特征。
    assert.equal(r.legacy_code, false, '迁移后新建项目 code 不是 LEGACY 回填特征')
    assert.equal(r.legacy_time && r.legacy_code, false, '迁移后新建项目不落入 V25 历史项目双重条件')
    if (r.legacy_time) insideTimeWindowWithoutLegacyCode++
    assert.equal((await db.query(`SELECT count(*)::int AS n FROM projects WHERE upper(code)=upper($1)`, [r.code])).rows[0].n, 1, 'code 唯一')
  }
  log(`迁移后新建 ${newProjectIds.length} 个项目：${insideTimeWindowWithoutLegacyCode} 个落在 +1s 时间窗内但均因 code 非 LEGACY 回填特征而未被 V25 历史判定命中（双重条件缺一不可）`)
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM management_audit_events`)).rows[0].n, legacyCount,
    '迁移后新建项目不产生 LEGACY 审计、V25 没有重复审计')
  // 所有新项目仍满足 active/status CHECK（默认 IN_PROGRESS/true）。
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM projects WHERE active IS DISTINCT FROM (status <> 'DELETED')`)).rows[0].n, 0)
  // 显式 code 保持原值；既有 code 未被触发器改写。
  for (const b of projectsBefore) {
    assert.equal((await db.query(`SELECT code FROM projects WHERE id=$1`, [b.id])).rows[0].code,
      'LEGACY-' + b.id.replaceAll('-', '').slice(0, 8))
  }

  // ---------- 9. 重复 migrate 无变更 ----------
  const allBeforeSecond = await snapshotAll(db)
  log('\n重复执行 migrate()（期望 No migration necessary）…')
  migrate(cfg)
  const allAfterSecond = await snapshotAll(db)
  assert.deepEqual(allAfterSecond, allBeforeSecond, '第二次 migrate 后全库表/行/内容指纹不变')
  assert.equal((await db.query(`SELECT version FROM runtime_schema`)).rows[0].version, LATEST_VERSION)
  assert.equal((await db.query(`SELECT count(*)::int AS n FROM flyway_schema_history`)).rows[0].n, Number(LATEST_VERSION))
  log(`重复 migrate：全库 ${Object.keys(allBeforeSecond).length} 张表行数与内容指纹不变，flyway 历史仍 27 条`)

  // ---------- 10. PASS 摘要 ----------
  log('\n================ V23 → V25 迁移兼容性对照：PASS ================')
  log(`业务表 ${businessTables.length} 张 / ${businessTotalBefore} 行：行数与整表内容指纹迁移前后零差异`)
  log(`账号 ${usersAfter.length} 个：id/login/enabled/auth_version/password_hash 摘要不变；system_role=USER；can_create_projects=false`)
  log(`成员关系 ${membersAfter.length} 条：完全不变`)
  log(`项目 ${legacyCount} 个历史项目：owner RESOLVED ${resolved} / UNRESOLVED ${unresolved}，审计 ${audits.length} 条（actor_login=system, actor_id=NULL）`)
  log(`历史 active=false 1 个 → active=true,status=ARCHIVED；DELETED 保持 active=false；CHECK rejected twice / allowed pair verified`)
  log(`旧 INSERT 路径（annotation_app，无 code）成功生成 ${generatedCode}；显式 code 不变；冲突回退成功；新增项目 ${newProjectIds.length} 个均 code 唯一合法`)
  log(`重复 migrate 无变更；共 52 张业务表（不含 flyway_schema_history）`)
  log('==================================================================')
}).then(async () => {
  const jar = process.env.LAS_V24_ONLY_JAR || join(resolve(import.meta.dirname, '../../..'), '.local/v24-only-api.jar')
  if (!existsSync(jar)) {
    console.log('\n未找到 V24-only jar（' + jar + '），跳过可选的两阶段边界验证；主 V23→最新对照已通过。')
    return
  }
  await boundaryCheck(jar)
}).catch(e => { console.error('V23→V25 迁移兼容性对照失败:', e); process.exitCode = 1 })
