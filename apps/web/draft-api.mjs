import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

function path(task) {
  return '/assignments/' + task.assignment_id + '/progress/' + task.my_progress.progress_id + '/draft'
}

const span = (start, end) => ({ id: randomUUID(), start, end, kind: 'pending', label: null, unit_id: null })
const create = { 'If-None-Match': '*' }
const match = tag => ({ 'If-Match': tag })

// 用第二份合成文书「甲🙂\n乙」验证坐标及权限。说理范围是 [1, 5)。
export async function checkDraftApi(clients, task, other) {
  const { a, b, reviewer, outsider } = clients
  const url = path(task)
  const progress = task.my_progress.progress_id
  const tag = revision => '"draft-' + progress + '-r' + revision + '"'
  const edit = (...spans) => ({ graph: { ...task.initial_draft.graph, spans }, layout: { zoom: 1.5 } })
  const first = edit(span(1, 3), span(4, 5))
  const write = (method, headers, data = first) => a.draft(url, method, headers, data)
  const post = (headers, data) => write('POST', headers, data)
  const patch = (headers, data) => write('PATCH', headers, data)
  const read = () => a.draft(url)

  assert.equal((await read()).body.code, 'DRAFT_NOT_CREATED')
  assert.equal((await post({})).status, 428)
  assert.equal((await patch({})).status, 428)
  assert.equal((await patch(match(tag(1)))).body.code, 'DRAFT_NOT_CREATED')
  assert.equal((await post({ ...create, ...match(tag(1)) })).status, 400)
  assert.equal((await post({ 'If-None-Match': tag(1) })).status, 400)
  for (const bad of ['*', 'W/' + tag(1), tag(1) + ', ' + tag(2)]) {
    assert.equal((await patch(match(bad))).body.code, 'INVALID_PRECONDITION')
  }
  for (const bad of [edit(span(1, 2)), edit(span(0, 1)), edit(span(3, 4)),
    edit(span(1, 5), span(4, 5)), edit(span(4, 5), span(1, 3))]) {
    assert.equal((await post(create, bad)).status, 422)
  }
  for (const change of [{ guide_version_id: randomUUID() }, { document_version_id: randomUUID() },
    { offset_unit: 'bytes' }, { relations: [{}] }, { units: [{}] }]) {
    const bad = { graph: { ...first.graph, ...change }, layout: {} }
    assert.equal((await post(create, bad)).status, 422)
  }
  assert.equal((await post(create, { ...first, revision: 79 })).status, 400)
  assert.equal((await read()).body.code, 'DRAFT_NOT_CREATED')
  assert.equal((await a.draft(url.replace(progress, randomUUID()), 'POST', create, first)).body.code, 'PROGRESS_STALE')

  const created = await Promise.all([post(create), post(create)])
  const winner = created.find(r => r.status === 201)
  const loser = created.find(r => r.status === 412)
  assert.deepEqual(created.map(r => r.status).sort(), [201, 412])
  assert.ok(winner.headers.location.endsWith(url))
  assert.equal(winner.headers.etag, tag(1))
  assert.equal(winner.body.progress_id, progress)
  assert.equal(winner.body.revision, 1)
  assert.ok(Number.isFinite(Date.parse(winner.body.updated_at)))
  assert.deepEqual(winner.body.graph, first.graph)
  assert.deepEqual(winner.body.layout, first.layout)
  assert.equal(loser.body.code, 'DRAFT_ALREADY_EXISTS')
  assert.equal(loser.body.latest_etag, tag(1))
  assert.deepEqual((await read()).body, winner.body)

  for (const [client, status] of [[b, 404], [reviewer, 403], [outsider, 404]]) {
    assert.equal((await client.draft(url)).status, status)
    const denied = await client.draft(url, 'PATCH', match(tag(1)), edit())
    assert.equal(denied.status, status)
    assert.equal(denied.body.latest_etag, undefined)
  }
  assert.equal((await b.draft(path(other))).body.code, 'DRAFT_NOT_CREATED')
  const wrong = tag(1).replace(progress, other.my_progress.progress_id)
  assert.equal((await patch(match(wrong))).status, 412)
  assert.equal((await patch(match(tag(1)), edit(span(2, 4)))).status, 422)
  const updates = await Promise.all([patch(match(tag(1)), edit()), patch(match(tag(1)), edit(span(4, 5)))])
  assert.deepEqual(updates.map(r => r.status).sort(), [200, 412])
  const current = updates.find(r => r.status === 200)
  const conflict = updates.find(r => r.status === 412)
  assert.equal(conflict.body.code, 'DRAFT_VERSION_CONFLICT')
  assert.equal(conflict.body.latest_etag, tag(2))
  assert.equal(conflict.body.current_revision, 2)
  assert.equal(current.headers.etag, tag(2))
  assert.equal((await read()).headers.etag, tag(2))
  assert.deepEqual((await read()).body, current.body)
  console.log('通过：首存与更新并发、原子修订、条件头、权限、版本绑定、越界和旧尝试保护')
}

export async function checkRevokedDrafts({ a, b }, task, other) {
  assert.equal((await a.draft(path(task))).status, 404)
  const tag = '"draft-' + task.my_progress.progress_id + '-r2"'
  assert.equal((await a.draft(path(task), 'PATCH', match(tag), task.initial_draft)).status, 404)
  assert.equal((await b.draft(path(other), 'POST', create, other.initial_draft)).status, 409)
}
