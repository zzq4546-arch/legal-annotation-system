import assert from 'node:assert/strict'
import { checkExamples } from './example-browser.mjs'
import { randomUUID } from 'node:crypto'
import { client, isolatedDatabase } from './workflow-api.mjs'

const click = (page, name) => page.getByRole('button', { name, exact: true }).click()
const see = (page, text) => page.getByText(text, { exact: true }).first().waitFor()
const put = (api, path, data, status = 200) => api.write(path, data, status, undefined, 'PUT')
const me = async page => (await page.request.get(process.env.LOCAL_WEB_URL + '/api/v1/me')).json()

async function grant(manager) {
  await manager.reload()
  // M6-09B：刷新后地址路由保留项目空间；只有停在首页时才需要点击“进入项目”。
  const projectArticle = manager.getByRole('article').filter({ hasText: '法律论证试点项目' })
  await manager.locator('.topbar, .rail, .mobile-bar').first().or(projectArticle).first().waitFor()
  if (await projectArticle.count()) await click(manager, '进入项目')
  await click(manager, '成员权限')
  await manager.getByLabel('账号', { exact: true }).fill('annotator_a')
  await manager.getByLabel('管理班级', { exact: true }).check()
  await click(manager, '保存权限')
  await see(manager, 'annotator_a 的权限已保存。')
}

async function create(page, teacher) {
  await see(page, '我创建的班级')
  await page.getByLabel('班级名称').fill('秋季一班')
  await page.route('**/classes', async route => {
    assert.equal((await route.fetch()).status(), 201)
    await route.abort()
  }, { times: 1 })
  await click(page, '创建班级')
  await click(page, '用原请求确认建班结果')
  await see(page, '学生名单（0）')
  await page.getByLabel('学生账号').fill('outsider')
  await click(page, '添加学生')
  await see(page, '学生名单（1）')
  const classes = (await teacher.get('/classes')).items
  assert.equal(classes.length, 1)
  await teacher.write('/classes', { name: ' 秋季一班 ' }, 409, randomUUID())
  await teacher.write('/classes', { name: ' ' }, 400, randomUUID())
  await teacher.write('/classes', { name: '二班', teacher_id: randomUUID() }, 400, randomUUID())
  return classes[0]
}

async function checkScope(base, admin, teacher, page, path, revision) {
  const data = { login: 'outsider', enrolled: false, revision }
  await admin.get(path, 403)
  const previous = (await admin.get('/members')).items.find(item => item.login === 'manager').capabilities
  await put(admin, '/members', { login: 'manager', previous, capabilities: [...previous, 'TEACH'] })
  assert.deepEqual((await admin.get('/classes')).items, [])
  await admin.get(path, 404)
  await put(admin, path, data, 404)
  const other = (await me(page)).projects.find(p => p.name === '独立项目')
  const foreign = client(base, other.project_id, page)
  await put(foreign, '/members', { login: 'annotator_a', previous: ['MANAGE_WORK'], capabilities: ['MANAGE_WORK', 'TEACH'] })
  await foreign.get(path, 404)
  await put(foreign, path, data, 404)
  await teacher.get('/members', 403)
  await teacher.get('/results', 403)
  await put(teacher, path, { ...data, enrolled: 'true' }, 400)
  for (const login of ['annotator_a', 'unknown_student']) {
    await put(teacher, path, { ...data, login, enrolled: true }, 422)
  }
}

async function switchStudent(page, accounts, login) {
  await click(page, '退出登录')
  await page.getByLabel('账号').fill(login)
  await page.getByLabel('密码').fill(accounts[login])
  await click(page, '登录')
  await see(page, login)
}

async function checkStudents({ base, signIn, accounts }, room, path, teacher) {
  const second = await teacher.write('/classes', { name: '秋季二班' }, 201, randomUUID())
  const otherPath = '/classes/' + second.class_id + '/members'
  const { revision } = await teacher.get(otherPath)
  await put(teacher, otherPath, { login: 'annotator_b', revision, enrolled: true })
  const page = await signIn('outsider')
  await see(page, '秋季一班')
  assert.equal(await page.getByRole('button',{name:'进入项目'}).count(),0)
  const expected = [{ ...room, teacher: 'annotator_a' }]
  assert.deepEqual((await me(page)).classes, expected)
  await client(base, accounts.project, page).get(path, 404)
  await switchStudent(page, accounts, 'annotator_b')
  await see(page, '秋季二班')
  assert.equal(await page.getByText('秋季一班').count(), 0)
  assert.deepEqual((await me(page)).classes, [{ ...second, teacher: 'annotator_a' }])
  await client(base, accounts.project, page).get(otherPath, 403)
  await switchStudent(page, accounts, 'outsider')
  const device = await signIn('outsider')
  for (const student of [page, device]) assert.deepEqual((await me(student)).classes, expected)
  return [page, device]
}

async function changeRoster(page, teacher, path, initial, students) {
  page.once('dialog', dialog => dialog.accept())
  await click(page, '移出班级')
  await see(page, '学生名单（0）')
  for (const student of students) {
    await student.reload()
    await student.getByRole('button',{name:'退出登录'}).waitFor()
    assert.equal(await student.getByRole('button',{name:'班级练习'}).count(),0)
  }
  const removed = await teacher.get(path)
  const add = { revision: removed.revision, login: 'outsider', enrolled: true }
  const [one, two] = await Promise.all([put(teacher, path, add), put(teacher, path, add)])
  assert.deepEqual(one, two)
  assert.deepEqual(one.students, ['outsider'])
  await put(teacher, path, { ...add, revision: initial.revision, enrolled: false }, 409)
  await page.getByLabel('学生账号').fill('annotator_b')
  await click(page, '添加学生')
  await see(page, '名单已变动，请刷新名单后再操作。')
  await click(page, '刷新名单')
  await see(page, '学生名单（1）')
  assert.equal((await me(students[0])).classes.length, 1)
}

export async function checkClasses(context) {
  const { base, accounts, manager, signIn } = context
  const admin = client(base, accounts.project, manager)
  const db = await isolatedDatabase()
  const formal = async () => (await db.query(`SELECT (SELECT count(*) FROM submissions) AS submissions,
    (SELECT count(*) FROM final_results) AS results, (SELECT count(*) FROM assignments) AS assignments`)).rows
  try {
    const before = await formal()
    await admin.get('/classes', 403)
    await grant(manager)
    const page = await signIn('annotator_a')
    const teacher = client(base, accounts.project, page)
    const room = await create(page, teacher)
    const path = '/classes/' + room.class_id + '/members'
    const initial = await teacher.get(path)
    await teacher.get('/example-sources', 403)
    await checkScope(base, admin, teacher, page, path, initial.revision)
    const students = await checkStudents(context, room, path, teacher)
    await changeRoster(page, teacher, path, initial, students)
    // 保留其他权限，单独撤销 TEACH 也必须使旧会话失效。
    await put(admin, '/members', { login: 'annotator_a', previous: ['TEACH'], capabilities: ['TEACH', 'ANNOTATE'] })
    await put(admin, '/members', { login: 'annotator_a', previous: ['TEACH', 'ANNOTATE'], capabilities: ['ANNOTATE'] })
    await teacher.get(path, 401)
    assert.deepEqual((await me(students[0])).classes, [])
    const events = await db.query("SELECT action FROM audit_events WHERE details->>'class_id'=$1 ORDER BY occurred_at", [room.class_id])
    assert.deepEqual(events.rows.map(row => row.action), ['CLASS_CREATED', 'STUDENT_ENROLLED', 'STUDENT_REMOVED', 'STUDENT_ENROLLED'])
    await checkExamples({ ...context, admin, room, students, db })
    assert.deepEqual(await formal(), before)
    console.log('通过：T10 班级授权、建班重试、名单并发和审计、跨教师和跨项目隔离、同浏览器换人、双会话退班和撤权')
  } finally {
    await db.end()
  }
}
