export type Credentials = { login: string; password: string }

export type User = {
  login: string
  user_id: string
  display_name?: string
  email?: string | null
  school?: string
  college?: string
  team?: string
  system_role?: 'USER' | 'ADMIN' | 'SUPER_ADMIN'
  can_create_projects?: boolean
  account_status?: 'ACTIVE' | 'PENDING' | 'DISABLED'
  classes: { class_id: string; name: string; teacher: string }[]
  projects: { project_id: string; name: string; status?: string; capabilities: string[] }[]
}

export const isStaff = (user?: User | null) => user?.system_role === 'ADMIN' || user?.system_role === 'SUPER_ADMIN'

// 仅将已知的接口错误展示给用户，网络异常交给页面统一处理。
export class SessionError extends Error {}

function requestTimeout(path: string) {
  if (/\/(figures|exports)\//.test(path)) return 75000
  return /\/(documents|imports|guides\/from-file)/.test(path) ? 30000 : 10000
}

export function request(path: string, options: RequestInit = {}) {
  const timeout = AbortSignal.timeout(requestTimeout(path))
  return fetch('/api/v1' + path, {
    cache: 'no-store',
    ...options,
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  })
}

export async function currentUser(): Promise<User | null> {
  const response = await request('/me')
  if (response.status === 401) return null
  if (!response.ok) throw Error('读取账号失败')
  return response.json()
}

export async function csrfToken(signal?: AbortSignal): Promise<string> {
  const response = await request('/auth/csrf', { signal })
  if (!response.ok) throw Error('安全令牌获取失败')
  return (await response.json()).token
}

async function post(path: string, body?: string) {
  return request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrfToken() },
    body,
  })
}

const messages: Record<number, string> = {
  400: '请输入有效的账号和密码。',
  401: '账号或密码错误，请重试。',
  403: '安全令牌已失效，请重试。',
  429: '尝试过多，请在一分钟后重试。',
}

function checkResponse(response: Response) {
  if (response.status === 204) return
  const message = messages[response.status]
  if (message) throw new SessionError(message)
  throw Error('服务不可用')
}

export async function login(credentials: Credentials): Promise<User> {
  const response = await post('/auth/login', JSON.stringify(credentials))
  checkResponse(response)
  // 登录会替换匿名会话，旧令牌随之失效。用新会话核实身份后才显示项目。
  await csrfToken()
  const user = await currentUser()
  if (!user) throw new SessionError('登录已失效，请重新登录。')
  return user
}

export async function setPassword(data: Credentials & { code: string }) {
  const response = await post('/auth/password', JSON.stringify(data))
  if (response.status === 400) throw new SessionError('请检查账号、新密码和设置码。设置码可能已使用或过期。')
  checkResponse(response)
}

export async function logout(): Promise<null> {
  const response = await post('/auth/logout')
  // 其他标签页可能已经退出。此时本页也应回到登录表单。
  if (response.status !== 401) checkResponse(response)
  return null
}
