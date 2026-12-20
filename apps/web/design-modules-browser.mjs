// 仅在隔离 PostgreSQL 和本机启动的应用上运行。使用 local profile 创建的合成账号。
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'

const base = process.env.LOCAL_WEB_URL
assert.match(base ?? '', /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(process.env.M1_TEST_DB, 'isolated')
const accounts = Object.fromEntries(readFileSync(process.env.DESIGN_TEST_ACCOUNTS, 'utf8').split('\n')
  .flatMap(line => line.includes('=') ? [line.split('=')] : []))
const project = '/projects/' + accounts.project
const documents = '/personal/documents'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const click = (page, name) => button(page, name).click()

async function api(page, path, status = 200, { method = 'GET', data, tag, key } = {}) {
  const headers = {}
  if (method !== 'GET') {
    const csrf = await page.request.get(base + '/api/v1/auth/csrf')
    headers['X-CSRF-Token'] = (await csrf.json()).token
  }
  if (tag) headers['If-Match'] = tag
  if (key) headers['Idempotency-Key'] = key
  const result = await page.request.fetch(base + '/api/v1' + path, { method, headers, data })
  const body = result.status() === 204 ? null : await result.json()
  assert.equal(result.status(), status, path + ' ' + (body?.message ?? ''))
  return { body, tag: result.headers().etag }
}

async function signIn(browser, login) {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(10000)
  await page.goto(base)
  await page.getByLabel('账号', { exact: true }).fill(login)
  await page.getByLabel('密码', { exact: true }).fill(accounts[login])
  await click(page, '登录')
  await button(page, '新建标注或打开个人文书').waitFor()
  return page
}

function graph(id, text, split) {
  const unit = { id: randomUUID(), name: '收货论证' }
  const spans = [{ start: 0, end: split }, { start: split, end: text.length }].map(span => ({
    ...span, id: randomUUID(), kind: 'proposition', label: 'SF', unit_id: unit.id,
  }))
  return { text, layout: {}, graph: { schema_version: '2.0', offset_unit: 'utf16',
    document_version_id: id, guide_version_id: id, units: [unit], spans,
    relations: [{ id: randomUUID(), type: 'S', args: spans.map(span => span.id), unit_id: unit.id }],
  } }
}

async function personalWork(teacher, student) {
  const start = '新建标注或打开个人文书'
  await click(teacher, start)
  const before = (await api(teacher, documents)).body.items
  await click(teacher, '打开签收单示例')
  assert.deepEqual((await api(teacher, documents)).body.items, before)
  await click(teacher, '保存到我的标注')
  await teacher.getByText('已保存 · 第 1 版', { exact: true }).waitFor()
  const doc = (await api(teacher, documents)).body.items.find(item => !before.some(old => old.document_id === item.document_id))
  assert.ok(doc)
  const path = documents + '/' + doc.document_id
  const first = await api(teacher, path)
  await api(student, path, 404)
  await api(student, path + '/versions/1', 404)
  const text = first.body.text
  const content = graph(doc.document_id, text, text.indexOf('。') + 1)
  const saved = await api(teacher, path, 200, { method: 'PUT', tag: first.tag, data: content })
  assert.equal(saved.body.revision, 2)
  const workbook = await teacher.request.get(base + '/api/v1' + path + '/versions/2/export.xlsx')
  assert.equal(workbook.status(), 200)
  assert.match(workbook.headers()['content-type'], /spreadsheetml/)
  assert.equal((await workbook.body()).subarray(0,4).toString('hex'), '504b0304')
  await api(student, path + '/versions/2/export.xlsx', 404)
  await api(teacher, path, 412, { method: 'PUT', tag: first.tag, data: content })
  assert.deepEqual((await api(teacher, path + '/versions/1')).body.graph.relations, [])
  const request = { document_id: doc.document_id, title: doc.title,
    content: { text, graph: first.body.graph, layout: first.body.layout } }
  assert.equal((await api(teacher, documents, 200, { method: 'POST', data: request })).body.revision, 2)
  const id = randomUUID()
  const other = { document_id: id, title: '转账短练材料', content: graph(id,'乙提交了转账凭证。乙已付款。',10) }
  const stored = await api(teacher, documents, 201, { method: 'POST', data: other })
  return [saved.body, stored.body]
}

async function setup(manager, teacher) {
  const members = (await api(manager, project + '/members')).body.items
  const previous = members.find(row => row.login === 'annotator_a').capabilities
  await api(manager, project + '/members', 200, { method: 'PUT', data: {
    login: 'annotator_a', previous, capabilities: [...new Set([...previous, 'TEACH', 'PUBLISH_EXAMPLES'])],
  } })
  const room = (await api(teacher, project + '/classes', 201, {
    method: 'POST', key: randomUUID(), data: { name: '设计模块验证班 ' + randomUUID().slice(0,8) },
  })).body
  const membersPath = project + '/classes/' + room.class_id + '/members'
  let roster = (await api(teacher, membersPath)).body
  for (const login of ['outsider', 'annotator_b']) {
    roster = (await api(teacher, membersPath, 200, {
      method: 'PUT', data: { login, enrolled: true, revision: roster.revision },
    })).body
  }
  return { room, roster, membersPath }
}

function publication(room, roster, source, overrides = {}) {
  return {
    class_id: room.class_id, title: '验证短练', result_ids: [],
    opens_at: new Date(Date.now()-60000).toISOString(), closes_at: new Date(Date.now()+3600000).toISOString(),
    release_policy: 'AFTER_SUBMISSION', retry_limit: 1, topics: ['DIRECTION'], short_practice: true,
    recipients: roster.students, roster_revision: roster.revision,
    personal_sources: [{ document_id: source.document_id, revision: source.revision }],
    ...overrides,
  }
}

async function openTeacher(teacher, room) {
  await teacher.goto(base + '/#/projects/' + accounts.project)
  await teacher.reload()
  await click(teacher, '发布样例')
  await teacher.getByLabel('发布班级').selectOption(room.class_id)
}

async function openStudent(student, room, title) {
  await student.reload()
  await click(student.getByRole('article').filter({ hasText: room.name }), '班级练习')
  await click(student.locator('.row').filter({ hasText: title }), '打开练习')
  await click(student, '开始或继续练习')
}

async function answerShort(student, relation) {
  await click(student, relation)
  await student.getByLabel(/已核对当前图示/).check()
  await click(student, '提交练习')
  await click(student, '确认提交')
  await button(student, '查看反馈').first().waitFor()
}

async function main(browser) {
  const manager = await signIn(browser, 'manager')
  const teacher = await signIn(browser, 'annotator_a')
  const student = await signIn(browser, 'outsider')
  const peer = await signIn(browser, 'annotator_b')
  const [source, followup] = await personalWork(teacher, student)
  const { room, roster, membersPath } = await setup(manager, teacher)
  const create = (input, status, key = randomUUID()) => api(teacher, project + '/examples', status,
    { method: 'POST', key, data: input })
  const input = publication(room, roster, source)
  const key = randomUUID()
  const { body: published } = await create(input, 201, key)
  assert.deepEqual((await create(input, 200, key)).body, published)
  const [id] = published.example_ids
  const learning = project + '/examples/' + id + '/learning'
  await openStudent(student, room, input.title)
  const [{ attempt_id: first }] = (await api(student, '/practice/examples/' + id + '/history')).body.items
  const draft = await api(student, '/practice/attempts/' + first)
  assert.equal(draft.body.graph.spans.length, 2)
  assert.deepEqual(draft.body.graph.relations, [])
  await api(student, '/practice/attempts/' + first + '/feedback', 404)
  await api(peer, '/practice/attempts/' + first, 404)
  await answerShort(student, '命题 2 支持命题 1')
  await click(student, '重新练习')
  await answerShort(student, '命题 1 支持命题 2')
  let stats = (await api(teacher, learning)).body
  const learner = stats.learners.find(row => row.login === 'outsider')
  assert.equal(learner.first_outcomes.DIRECTION, 'INCORRECT')
  assert.equal(learner.latest_outcomes.DIRECTION, 'CORRECT')
  assert.equal(stats.learners.find(row => row.login === 'annotator_b').first, null)
  await api(student, learning, 404)
  await openTeacher(teacher, room)
  await click(teacher.getByRole('article').filter({ hasText: input.title }), '学情分析与补练')
  await teacher.getByText('完成率 1/2（50%） · 首次错误率 1/1（100%）', { exact: true }).waitFor()
  await teacher.getByText('outsider · 错误 · 最近重试正确', { exact: true }).waitFor()
  await click(teacher, '给首次答错的学生发补练')
  await teacher.getByRole('heading', { name: '发布定向补练' }).waitFor()
  assert.equal(await teacher.locator('input[name=recipient]').count(), 1)
  const targeted = publication(room, roster, followup, {
    title: '新材料补练', followup_of: id, recipients: ['outsider'],
  })
  await api(teacher, membersPath, 200, { method: 'PUT', data: {
    login: 'annotator_b', enrolled: false, revision: roster.revision,
  } })
  assert.equal((await create(targeted, 409)).body.code, 'ROSTER_CHANGED')
  const after = (await api(teacher, membersPath)).body
  const renewed = (await api(teacher, membersPath, 200, { method: 'PUT', data: {
    login: 'annotator_b', enrolled: true, revision: after.revision,
  } })).body
  assert.notEqual(renewed.revision, roster.revision)
  const rosterReloaded = teacher.waitForResponse(response => response.url().endsWith('/learning'))
  await click(teacher, '刷新学情')
  assert.equal((await (await rosterReloaded).json()).roster_revision, renewed.revision)
  await click(teacher, '给首次答错的学生发补练')
  await teacher.locator('input[name=personal][value="' + followup.document_id + '"]').check()
  await teacher.getByLabel('支持方向短练（固定给定命题）').check()
  await teacher.getByLabel('练习名称').fill(targeted.title)
  teacher.once('dialog', dialog => dialog.accept())
  const response = teacher.waitForResponse(result => result.url().endsWith('/examples') && result.request().method() === 'POST')
  await click(teacher, '确认发布练习')
  const savedFollowup = await response
  assert.equal(savedFollowup.status(), 201)
  const [extra] = (await savedFollowup.json()).example_ids
  await api(peer, '/practice/examples/' + extra, 404)
  await api(student, '/practice/examples/' + extra)
  const review = { method: 'POST', key: randomUUID(), data: { topic: 'DIRECTION', outcome: 'CORRECT', reason: '接受并复核学生说明。' } }
  const reviewPath = project + '/practice-submissions/' + first + '/topic-reviews'
  await api(teacher, reviewPath, 204, review)
  await api(teacher, reviewPath, 204, review)
  stats = (await api(teacher, learning)).body
  assert.equal(stats.learners.find(row => row.login === 'outsider').first_outcomes.DIRECTION, 'CORRECT')
  assert.equal((await api(teacher, project + '/examples/' + extra + '/learning')).body.followup_of, id)
}

const browser = await chromium.launch({ channel: 'chrome' })
try {
  await main(browser)
  console.log('通过：个人临时稿、跨账号隔离、历史版本、重复保存、短练交卷、重试统计、名单变化、定向补练及复核')
} finally {
  await browser.close()
}
