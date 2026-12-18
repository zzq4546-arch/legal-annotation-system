import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import pg from 'pg'
import { checkDraftApi, checkRevokedDrafts } from './draft-api.mjs'

// 使用浏览器已建立的独立会话，实际走 Vite 代理、Spring Security 和 PostgreSQL。
export function client(base, project, page) {
  const api = base + '/api/v1'
  const root = api + '/projects/' + project
  async function call(path, expected = 200, options = {}) {
    const response = await page.request.fetch(root + path, options)
    const status = response.status()
    const body = status === 204 ? null : await response.json()
    assert.ok([expected].flat().includes(status), path + ' 收到 ' + status + ' ' + (body?.code ?? ''))
    if (status >= 400) assert.ok(body.request_id && body.message && body.code)
    return body
  }
  async function write(path, data, expected, key, method = 'POST') {
    const csrf = await (await page.request.get(api + '/auth/csrf')).json()
    const headers = { 'X-CSRF-Token': csrf.token }
    if (key) headers['Idempotency-Key'] = key
    const upload = path==='/reimports/preflight' || path==='/guides/from-file' || path.startsWith('/documents') || path==='/imports' || /^\/imports\/[^/]+\/retry$/.test(path)
    const payload = upload ? { multipart: data } : { data }
    return call(path, expected, { method, headers, ...payload })
  }
  async function draft(path, method = 'GET', condition = {}, data) {
    const headers = { ...condition }
    if (method !== 'GET') {
      const csrf = await (await page.request.get(api + '/auth/csrf')).json()
      headers['X-CSRF-Token'] = csrf.token
    }
    const response = await page.request.fetch(root + path, { method, data, headers })
    return { status: response.status(), headers: response.headers(), body: await response.json() }
  }
  return { get: call, write, draft }
}

async function checkDocuments(manager, a, db) {
  const file = { name: '示例.txt', mimeType: 'text/plain', buffer: Buffer.from('\uFEFF甲🙂\r\n乙') }
  const preview = '/documents/preview'
  await a.write(preview, { file }, 403)
  await manager.write(preview, { file, text: '同时提交了两份' }, 400)
  await manager.write(preview, { file, extra: '未知字段' }, 400)
  await manager.get(preview, 403, { method: 'POST', multipart: { file } })
  await manager.write(preview, { file: { ...file, buffer: Buffer.from([0xff]) } }, 415)
  await manager.write(preview, { file: { ...file, buffer: Buffer.alloc(2097153, 65) } }, 413)
  await manager.write(preview, { text: '   ' }, 422)
  const result = await manager.write(preview, { file }, 200)
  assert.equal(result.text, '甲🙂\n乙')
  assert.equal(result.utf16_length, 5)
  assert.equal(result.original_sha256, createHash('sha256').update(file.buffer).digest('hex'))
  const body = {
    title: '文件导入试验', file, original_sha256: result.original_sha256,
    reasoning_start: '1', reasoning_end: '5', case_type: '测试',
  }
  const save = (data, status, key = randomUUID()) => manager.write('/documents', data, status, key)
  for (const end of ['1', '2', '6']) await save({ ...body, reasoning_end: end }, 422)
  const changed = await save({ ...body, file: { ...file, buffer: Buffer.from('已替换') } }, 409)
  assert.equal(changed.code, 'DOCUMENT_PREVIEW_CHANGED')
  assert.equal((await manager.get('/documents')).items.length, 1)
  const key = randomUUID()
  const frozen = await save(body, 201, key)
  assert.deepEqual(await save(body, 200, key), frozen)
  await save({ ...body, title: '另一案' }, 409, key)
  const next = await save({ ...body, document_id: frozen.document_id, reasoning_start: '0' }, 201)
  assert.equal(next.version_no, 2)
  const old = await manager.get('/documents/' + frozen.document_version_id)
  assert.deepEqual(old, frozen)
  assert.equal(old.text.slice(old.reasoning_span.start, old.reasoning_span.end), '🙂\n乙')
  const query = await db.query('SELECT original_bytes,confirmed_by FROM document_versions WHERE id=$1',
    [frozen.document_version_id])
  assert.deepEqual(query.rows[0].original_bytes, file.buffer)
  assert.ok(query.rows[0].confirmed_by)
  console.log('通过：权限、非法 UTF-8、空白、超限、代理对、换文件、冻结重试和原件回读')
  return frozen
}

function checkInitialGraph(assignment) {
  assert.equal(assignment.may_edit, true)
  assert.equal(assignment.may_submit, true)
  assert.deepEqual(assignment.initial_draft, {
    graph: {
      schema_version: '2.0', offset_unit: 'utf16',
      document_version_id: assignment.document.document_version_id,
      guide_version_id: assignment.guide.guide_version_id,
      spans: [], units: [], relations: [],
    },
    layout: {},
  })
}

// 草稿表启用了行级权限，必须按每个标注员的身份分别查，才能确认本页操作没有落库。
async function checkNoDrafts(db, project, annotator) {
  await db.query('BEGIN')
  try {
    await db.query(`SELECT set_config('annotation.project_id',$1,true),
      set_config('annotation.actor_id',$2,true)`, [project, annotator])
    const result = await db.query('SELECT progress_id FROM drafts')
    assert.equal(result.rowCount, 0)
  } finally {
    await db.query('ROLLBACK')
  }
}

async function checkTasks(clients, accounts, doc, db) {
  const { manager, a, b, reviewer, outsider } = clients
  const guide = await manager.write('/guides', { version: '试验 2', content: '独立切分。' }, 201)
  const path = '/guides/' + guide.guide_version_id
  await a.write('/guides', { version: 'x', content: 'x' }, 403)
  await manager.write('/guides', { version: '试验 2', content: '修改' }, 409)
  const body = {
    title: '第二轮试验', document_version_id: doc.document_version_id,
    guide_version_id: guide.guide_version_id, lead_user_id: accounts['reviewer.id'],
    annotator_ids: [accounts['annotator_a.id'], accounts['annotator_b.id']],
  }
  const create = (input, status, key = randomUUID()) => manager.write('/tasks', input, status, key)
  await create({ ...body, lead_user_id: body.annotator_ids[0] }, 422)
  await create({ ...body, annotator_ids: [body.annotator_ids[0], body.annotator_ids[0]] }, 422)
  await create({ ...body, lead_user_id: accounts['outsider.id'] }, 422)
  await create({ ...body, guide_version_id: randomUUID() }, 404)
  const key = randomUUID()
  const [one, two] = await Promise.all([create(body, [200,201], key), create(body, [200,201], key)])
  assert.deepEqual(one, two)
  await create({ ...body, title: '冲突' }, 409, key)
  assert.equal((await manager.get('/work-items')).items.length, 2)
  const counts = await db.query(`SELECT (SELECT count(*) FROM tasks) AS tasks,
      (SELECT count(*) FROM assignments) AS assignments, (SELECT count(*) FROM phase_progress) AS progress`)
  assert.deepEqual(counts.rows[0], { tasks: '2', assignments: '4', progress: '4' })
  const work = '/work-items/' + one.work_item_id
  const launch = (expected, id = randomUUID()) => manager.write(work + '/start', undefined, expected, id)
  await launch(409)
  assert.equal((await a.get(path)).acknowledged_at, null)
  await a.write(path + '/ack', undefined, 204, undefined, 'PUT')
  const first = await a.get(path)
  await a.write(path + '/ack', undefined, 204, undefined, 'PUT')
  assert.deepEqual(await a.get(path), first)
  assert.equal((await b.get(path)).acknowledged_at, null)
  await launch(409)
  await b.write(path + '/ack', undefined, 204, undefined, 'PUT')
  const start = randomUUID()
  assert.deepEqual(await launch(200, start), await launch(200, start))
  await launch(409)
  await a.get('/work-items', 403)
  await reviewer.get(work + '/slots', 403)
  await outsider.get(work, 404)
  const firstPage = await manager.get('/members?limit=1')
  const secondPage = await manager.get('/members?limit=1&cursor=' + firstPage.next_cursor)
  assert.notEqual(firstPage.items[0].user_id, secondPage.items[0].user_id)
  const mine = (await a.get('/assignments')).items
  const theirs = (await b.get('/assignments')).items
  assert.equal(mine.length, 2)
  assert.equal(mine[0].my_progress.state, 'IN_PROGRESS')
  assert.doesNotMatch(JSON.stringify(mine), /annotator_b|lead_user_id|read_count/)
  const next = await a.write('/assignments/next', undefined, 200)
  assert.equal(next.assignment_id, mine[0].assignment_id)
  checkInitialGraph(next)
  await a.get('/assignments/' + theirs[0].assignment_id, 404)
  const myPath = '/assignments/' + mine[1].assignment_id
  const otherPath = '/assignments/' + theirs[1].assignment_id
  const claim = () => a.write(myPath + '/claim', undefined, 200)
  const [left,right] = await Promise.all([claim(), claim()])
  assert.deepEqual(left, right)
  assert.equal(left.document.document_version_id, doc.document_version_id)
  assert.equal(left.guide.guide_version_id, guide.guide_version_id)
  checkInitialGraph(left)
  assert.deepEqual(await a.get(myPath), left)
  const other = await b.write(otherPath + '/claim', undefined, 200)
  checkInitialGraph(other)
  assert.notEqual(left.my_progress.progress_id, other.my_progress.progress_id)
  for (const actor of body.annotator_ids) await checkNoDrafts(db, accounts.project, actor)
  console.log('通过：起始空图绑定文书和指南版本，甲乙尝试独立，领取、复查和自动保存触发前的划框未写入草稿表')
  await checkDraftApi(clients, left, other)
  await outsider.get(myPath, 404)
  await reviewer.get(myPath, 403)
  const revoke = work + '/slots/' + mine[1].assignment_id + '/revoke'
  await manager.write(revoke, { reason: '测试交接' }, 204)
  await a.get(myPath, 404)
  await a.write(myPath + '/claim', undefined, 404)
  await b.get(otherPath, 409)
  await checkRevokedDrafts(clients, left, other)
  assert.equal((await b.get('/assignments')).items.length, 2)
  assert.equal((await a.get('/assignments')).items.length, 1)
  assert.equal((await a.get('/assignments/' + mine[0].assignment_id)).guide.version, 'v1.2')
  const events = await db.query('SELECT * FROM audit_events WHERE work_item_id=$1', [one.work_item_id])
  assert.equal(events.rows.filter(row => row.action === 'ASSIGNMENT_CLAIMED').length, 2)
  const event = events.rows.find(row => row.action === 'ASSIGNMENT_REVOKED')
  assert.equal(event.actor_id, accounts['manager.id'])
  assert.ok(event.occurred_at && event.details.reason === '测试交接')
  console.log('通过：版本确认隔离、并发创建与领取、两个轮次、盲标隔离、撤销暂停和审计')
}

async function checkMembers(base, accounts, pages, clients, db, document) {
  const { manager, a, outsider } = clients
  await a.get('/members', 403)
  await outsider.get('/members', 404)
  const change = data => manager.write('/members', data, 200, undefined, 'PUT')
  await manager.write('/members', { login: 'manager', previous: ['MANAGE_WORK'], capabilities: [] }, 409, undefined, 'PUT')
  const other = randomUUID()
  await db.query("INSERT INTO projects(id,name) VALUES ($1,'独立项目')", [other])
  await db.query('INSERT INTO project_members(project_id,user_id,can_manage) VALUES ($1,$2,true)',
    [other,accounts['annotator_a.id']])
  const otherClient = client(base, other, pages.a)
  await otherClient.get('/members', 200)
  await otherClient.get('/documents/' + document.document_version_id, 404)
  const actual = await pages.a.request.get(base + '/api/v1/me')
  const mine = (await actual.json()).projects
  assert.deepEqual(mine.find(item => item.project_id === other).capabilities, ['MANAGE_WORK'])
  assert.deepEqual(mine.find(item => item.project_id === accounts.project).capabilities, ['ANNOTATE'])
  await client(base, other, pages.manager).get('/members', 404)
  await change({ login: 'outsider', previous: [], capabilities: ['ANNOTATE'] })
  await outsider.get('/assignments', 200)
  await change({ login: 'outsider', previous: ['ANNOTATE'], capabilities: [] })
  await outsider.get('/assignments', 401)
  const events = await db.query("SELECT * FROM audit_events WHERE action='MEMBER_REVOKED'")
  assert.ok(events.rows.some(row => row.actor_id === accounts['manager.id'] && row.occurred_at &&
    row.details.user_id === accounts['outsider.id'] && row.details.before[0] === 'ANNOTATE'))
  console.log('通过：最后负责人保护、双项目差异权限、跨项目文书隔离、旧会话作废与变更审计')
}

export async function isolatedDatabase() {
  assert.equal(process.env.M1_TEST_DB, 'isolated')
  const { owner } = JSON.parse(readFileSync('../../.local/credentials.json', 'utf8'))
  const db = new pg.Client({ host: '127.0.0.1', port: Number(process.env.LOCAL_DB_PORT),
    database: 'annotation', user: 'annotation_owner', password: owner })
  await db.connect()
  return db
}

export async function checkProtocol(base, accounts, pages) {
  const db = await isolatedDatabase()
  try {
    const clients = Object.fromEntries(Object.entries(pages).map(([name,page]) =>
      [name,client(base,accounts.project,page)]))
    const doc = await checkDocuments(clients.manager, clients.a, db)
    await checkTasks(clients, accounts, doc, db)
    await checkMembers(base, accounts, pages, clients, db, doc)
  } finally {
    await db.end()
  }
}
