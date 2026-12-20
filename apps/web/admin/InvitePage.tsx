import { useEffect, useState, type FormEvent } from 'react'
import { csrfToken, currentUser, login, logout, request, SessionError, type Credentials, type User } from '../src/session'
import { Brand } from '../src/Studio'

type Info = { project_id: string; project_name: string; capabilities: string[] }
type Joined = (projectId: string, userId: string) => Promise<void>
type Props = { token: string; user: User | null; initializing: boolean; onJoined: Joined }
type Registration = Credentials & { display_name: string; email: string; college: string }

function hasProject(user: User, project: string) {
  return user.projects.some(item => item.project_id === project)
}

async function responseError(response: Response, fallback: string) {
  const problem = await response.json().catch(() => null)
  return new SessionError(problem?.message || fallback)
}

async function postInvite(path: string, data: object) {
  const response = await request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': await csrfToken() },
    body: JSON.stringify(data),
  })
  if (!response.ok) throw await responseError(response, '邀请操作未完成，请重试。')
}

function useInvite(token: string) {
  const [info, setInfo] = useState<Info>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    async function read() {
      try {
        const response = await request('/public/invites/' + token, { signal: controller.signal })
        if (!response.ok) throw await responseError(response, '邀请不可用，请联系邀请人。')
        setInfo(await response.json())
      } catch (cause) {
        if (!controller.signal.aborted) setError(inviteError(cause, '暂时无法读取邀请，请刷新后重试。'))
      }
    }
    void read()
    return () => controller.abort()
  }, [token])
  return { info, error }
}

function inviteError(cause: unknown, fallback: string) {
  return cause instanceof SessionError ? cause.message : fallback
}

export function InvitePage({ token, user, initializing, onJoined }: Props) {
  const { info, error } = useInvite(token)
  return <main className="entry"><div className="login-panel public-panel wide-public">
    <Brand />
    <h1>{info ? '加入「' + info.project_name + '」' : '项目邀请'}</h1>
    {error && <p role="alert">{error}</p>}
    <InviteContent info={info} error={error} initializing={initializing} token={token} user={user} onJoined={onJoined}/>
    <p><a href="/">{user ? '返回个人工作空间' : '返回登录'}</a></p>
  </div></main>
}

function InviteContent({ info, error, initializing, ...props }: Props & { info?: Info; error: string }) {
  if (error) return null
  if (initializing || !info) return <p role="status">正在读取邀请和登录状态…</p>
  return <>
    <p>邀请角色 {info.capabilities.join('、')}</p>
    <JoinInvite {...props} info={info}/>
  </>
}

function JoinInvite({ token, user, onJoined, info }: Omit<Props, 'initializing'> & { info: Info }) {
  const [signedIn, setSignedIn] = useState<User>()
  const [registeredLogin, setRegisteredLogin] = useState('')
  const [membership, setMembership] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const account = user ?? signedIn
  const project = info.project_id

  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (cause) {
      setError(inviteError(cause, '未能确认操作结果，请检查连接后重试。'))
    } finally {
      setBusy(false)
    }
  }

  async function join(identity: User) {
    if (!hasProject(identity, project) && membership !== identity.user_id) {
      await acceptInvite(token, project, identity)
    }
    setMembership(identity.user_id)
    await onJoined(project, identity.user_id)
  }

  async function signInAndJoin(credentials: Credentials) {
    const identity = await login(credentials)
    setSignedIn(identity)
    await join(identity)
  }

  async function registerAndJoin(data: Registration) {
    await postInvite('/public/invites/' + token + '/register', data)
    setRegisteredLogin(data.login)
    try {
      await signInAndJoin({ login: data.login, password: data.password })
    } catch (cause) {
      throw new SessionError('账号已创建并加入项目。' + inviteError(cause, '未能自动登录，请用刚注册的账号登录。'))
    }
  }

  async function switchUser() {
    await logout()
    location.reload()
  }

  return <>
    {error && <p role="alert">{error}</p>}
    {account ? <SignedInInvite account={account} busy={busy}
      alreadyJoined={hasProject(account, project) || membership === account.user_id}
      join={() => void run(() => join(account))} switchUser={() => void run(switchUser)} />
      : <InviteForms key={registeredLogin} registeredLogin={registeredLogin} busy={busy} clearError={() => setError('')}
        signIn={credentials => void run(() => signInAndJoin(credentials))}
        register={data => void run(() => registerAndJoin(data))}/>}
  </>
}

async function acceptInvite(token: string, project: string, identity: User) {
  try {
    await postInvite('/invites/' + token + '/accept', { expected_user_id: identity.user_id })
  } catch (cause) {
    // 邀请可能已被成功消费，只是响应丢失。核对原账号是否已经拥有该项目。
    const latest = await currentUser().catch(() => null)
    if (latest?.user_id === identity.user_id && hasProject(latest, project)) return
    throw cause
  }
}

function SignedInInvite({ account, busy, alreadyJoined, join, switchUser }: {
  account: User; busy: boolean; alreadyJoined: boolean; join: () => void; switchUser: () => void
}) {
  return <div>
    <p>当前账号 {account.display_name || account.login}</p>
    <div className="actions">
      <button type="button" disabled={busy} onClick={join}>{alreadyJoined ? '打开项目' : '确认加入项目'}</button>
      <button type="button" className="quiet" disabled={busy} onClick={switchUser}>切换账号</button>
    </div>
  </div>
}

function field(form: FormData, name: string) {
  return String(form.get(name) ?? '')
}

function credentials(form: FormData): Credentials {
  return { login: field(form, 'login').trim(), password: field(form, 'password') }
}

function registration(form: FormData): Registration {
  return { ...credentials(form), display_name: field(form, 'display_name').trim(),
    email: field(form, 'email').trim(), college: field(form, 'college').trim() }
}

type FormProps = {
  busy: boolean; registeredLogin: string; clearError: () => void
  signIn: (value: Credentials) => void; register: (value: Registration) => void
}

function InviteForms({ busy, registeredLogin, clearError, signIn, register }: FormProps) {
  const [mode, setMode] = useState(registeredLogin ? 'login' : 'register')
  function change(next: string) {
    setMode(next)
    clearError()
  }
  return <>
    <div className="admin-tabs">
      <button type="button" aria-pressed={mode === 'register'} disabled={busy} onClick={() => change('register')}>新用户注册</button>
      <button type="button" aria-pressed={mode === 'login'} disabled={busy} onClick={() => change('login')}>已有账号登录</button>
    </div>
    {mode === 'login' ? <LoginInvite busy={busy} loginName={registeredLogin} submit={signIn}/>
      : <RegisterInvite busy={busy} submit={register}/>}
  </>
}

function LoginInvite({ busy, loginName, submit }: { busy: boolean; loginName: string; submit: (value: Credentials) => void }) {
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit(credentials(new FormData(event.currentTarget)))
  }
  return <form className="public-form" onSubmit={send}>
    <label>账号<input name="login" autoComplete="username" required defaultValue={loginName}/></label>
    <label>密码<input name="password" autoComplete="current-password" type="password" required/></label>
    <button disabled={busy}>{busy ? '正在加入…' : '登录并加入项目'}</button>
  </form>
}

function RegisterInvite({ busy, submit }: { busy: boolean; submit: (value: Registration) => void }) {
  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit(registration(new FormData(event.currentTarget)))
  }
  return <form className="public-form" onSubmit={send}>
    <label>姓名<input name="display_name" autoComplete="name" maxLength={120} required/></label>
    <label>登录账号<input name="login" autoComplete="username" minLength={3} maxLength={64} required/></label>
    <label>密码（至少 12 位）<input name="password" autoComplete="new-password" type="password" minLength={12} maxLength={1024} required/></label>
    <details><summary>选填资料</summary>
      <label>邮箱<input name="email" autoComplete="email" type="email" maxLength={200}/></label>
      <label>学院<input name="college" maxLength={200}/></label>
    </details>
    <button disabled={busy}>{busy ? '正在加入…' : '注册并加入项目'}</button>
  </form>
}
