import test from 'node:test'
import assert from 'node:assert/strict'
import { parseSpaceRoute, spaceRouteHash, resolveSpace } from './src/routes.ts'

const p1 = '11111111-1111-4111-8111-111111111111'
const p2 = '22222222-2222-4222-8222-222222222222'
const staff = { user_id: 'u1', system_role: 'SUPER_ADMIN', projects: [{ project_id: p1 }] }
const annotator = { user_id: 'u2', system_role: 'USER', projects: [{ project_id: p2 }] }

test('工作空间地址解析：项目、管理中心、首页与未知路径', () => {
  assert.deepEqual(parseSpaceRoute('#/projects/' + p1), { kind: 'project', projectId: p1 })
  assert.deepEqual(parseSpaceRoute('#/projects/' + p1.toUpperCase() + '?tab=x'), { kind: 'project', projectId: p1 })
  assert.deepEqual(parseSpaceRoute('#/admin'), { kind: 'admin' })
  assert.deepEqual(parseSpaceRoute('#/'), { kind: 'home' })
  assert.deepEqual(parseSpaceRoute(''), { kind: 'home' })
  assert.deepEqual(parseSpaceRoute('#/projects/not-a-uuid'), { kind: 'home' })
  assert.deepEqual(parseSpaceRoute('#/projects/' + p1 + '/extra'), { kind: 'home' })
})

test('从选中空间生成可分享地址，切换用户不会复用旧用户 ID', () => {
  assert.equal(spaceRouteHash('u1/admin', 'u1'), '#/admin')
  assert.equal(spaceRouteHash('u2/' + p2, 'u2'), '#/projects/' + p2)
  assert.equal(spaceRouteHash('u1/' + p1, 'u2'), '#/')
  assert.equal(spaceRouteHash('', 'u1'), '#/')
})

test('刷新或直接打开项目地址：仍按当前账号的项目列表核验', () => {
  assert.deepEqual(resolveSpace({ kind: 'project', projectId: p1 }, staff), { selected: 'u1/' + p1, denied: '' })
  const denied = resolveSpace({ kind: 'project', projectId: p1 }, annotator)
  assert.equal(denied.selected, '')
  assert.match(denied.denied, /无法进入该项目/)
  assert.deepEqual(resolveSpace({ kind: 'project', projectId: p1 }, null), { selected: '', denied: '' })
})

test('直接打开管理中心地址：非管理员回到首页并得到权限说明', () => {
  assert.equal(resolveSpace({ kind: 'admin' }, staff).selected, 'u1/admin')
  const denied = resolveSpace({ kind: 'admin' }, annotator)
  assert.equal(denied.selected, '')
  assert.match(denied.denied, /没有系统管理中心权限/)
})

test('首页路由不产生拒绝提示', () => {
  assert.deepEqual(resolveSpace({ kind: 'home' }, annotator), { selected: '', denied: '' })
})
