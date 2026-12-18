// M6-09B：工作空间地址只描述“要去的空间”，不保存用户 ID。
// 刷新或直接打开地址时，由当前登录身份重新核验项目/管理权限；无权限时回到首页并说明原因。
export type SpaceRoute =
  | { kind: 'home' }
  | { kind: 'admin' }
  | { kind: 'project'; projectId: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function parseSpaceRoute(hash: string): SpaceRoute {
  const raw = hash.startsWith('#/') ? hash.slice(1) : ''
  const path = raw.split('?')[0].replace(/\/+$/, '')
  if (path === '/admin') return { kind: 'admin' }
  const match = /^\/projects\/([^/]+)$/.exec(path)
  if (match && UUID.test(match[1])) return { kind: 'project', projectId: match[1].toLowerCase() }
  return { kind: 'home' }
}

// 应用内部仍以 `${userId}/admin` 或 `${userId}/${projectId}` 表示选中的空间。
function spaceRest(space: string, userId: string): string {
  if (!userId || !space.startsWith(userId + '/')) return ''
  return space.slice(userId.length + 1)
}

export function spaceRouteHash(space: string, userId: string): string {
  const rest = spaceRest(space, userId)
  if (rest === 'admin') return '#/admin'
  return UUID.test(rest) ? '#/projects/' + rest : '#/'
}

export type SpaceUser = {
  user_id: string
  system_role?: string
  projects: { project_id: string }[]
}

export type SpaceResolution = { selected: string; denied: string }

function resolveAdmin(user: SpaceUser): SpaceResolution {
  const staff = user.system_role === 'ADMIN' || user.system_role === 'SUPER_ADMIN'
  return staff
    ? { selected: user.user_id + '/admin', denied: '' }
    : { selected: '', denied: '当前账号没有系统管理中心权限，已返回个人工作空间。' }
}

function resolveProject(projectId: string, user: SpaceUser): SpaceResolution {
  const project = user.projects.find(item => item.project_id === projectId)
  return project
    ? { selected: user.user_id + '/' + project.project_id, denied: '' }
    : { selected: '', denied: '无法进入该项目：项目不存在、已删除，或你的访问权限已被收回。' }
}

export function resolveSpace(route: SpaceRoute, user: SpaceUser | null): SpaceResolution {
  if (!user || route.kind === 'home') return { selected: '', denied: '' }
  return route.kind === 'admin' ? resolveAdmin(user) : resolveProject(route.projectId, user)
}
