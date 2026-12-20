import { useEffect, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { Health } from './Health'
import { useSession } from './useSession'
import { setPassword, SessionError, type Credentials, type User } from './session'
import { AdminCenter } from '../admin/AdminCenter'
import { LoginPublicMeta, PublicRoute } from '../admin/PublicPages'
import { CreateProjectLayer, NoticeLine } from '../admin/OverlayLayers'
import { HomeExtras } from '../admin/HomeExtras'
import { HomeActions } from '../admin/HomeActions'
import './style.css'
import './studio.css'
import './workspace.css'
import './navigation.css'
import './settings.css'
import './upload.css'
import './segmentation.css'
import './diagram.css'
import './motion.css'
import '../admin/admin.css'
import { Workspace } from './Workspace'
import { Practice } from './Practice'
import { PersonalAnnotations } from './PersonalAnnotations'
import { Brand, Icon } from './Studio'
import { EmptyState } from './Feedback'
import { PreferencesProvider } from './PreferencesProvider'
import { useLayer } from './useLayer'
import { SettingsDialog, type SettingsTab } from './SettingsDialog'
import { parseSpaceRoute, resolveSpace, spaceRouteHash } from './routes'
import { ErrorBoundary } from './ErrorBoundary'

function App() {
  const session = useSession()
  const { user, busy, notice, login, logout, reload } = session
  // 地址栏只保存空间（项目/管理中心），不保存用户 ID；刷新与前进后退统一由 hashchange 驱动。
  const [hash, setHash] = useState(() => location.hash)
  const [settings, setSettings] = useState<SettingsTab | null>(null)
  const [createProject, setCreateProject] = useState(false)
  const layer = useLayer(settings !== null)
  const returnFocus = useRef<HTMLElement | null>(null)
  const invitationUrl = location.href
  const userId = user?.user_id ?? 'visitor'
  const route = parseSpaceRoute(hash)
  const resolved = resolveSpace(route, user)
  const selected = resolved.selected

  useEffect(() => {
    const change = () => setHash(location.hash)
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])

  function select(value: string) {
    const next = spaceRouteHash(value, userId)
    if (location.hash === next) setHash(next)
    else location.hash = next
  }

  function openSettings(tab: SettingsTab = 'general') {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setSettings(tab)
  }

  function closeSettings() {
    setSettings(null)
    restoreSettingsFocus(returnFocus.current)
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key === ',') {
        event.preventDefault()
        openSettings('general')
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  function exit() {
    setSettings(null)
    select('')
    void logout()
  }

  async function projectCreated(projectId: string) {
    setCreateProject(false)
    const next = await reload()
    const path = '#/projects/' + projectId
    // 只有 /me 已确认新项目可进入时才切换空间；否则留在首页显示会话核验提示。
    location.hash = next?.projects.some(item => item.project_id === projectId) ? path : '#/'
    setHash(location.hash)
  }

  async function openJoinedProject(projectId: string, expectedUser: string) {
    const next = await reload()
    if (location.href !== invitationUrl) return
    if (!next || next.user_id !== expectedUser || !next.projects.some(project => project.project_id === projectId)) {
      throw new SessionError('暂时无法打开项目，请检查当前账号后重试。')
    }
    window.history.replaceState(null, '', '/#/projects/' + projectId)
    setHash(location.hash)
  }

  const publicPage = PublicRoute({ user, initializing: session.initializing, onJoined: openJoinedProject })
  if (publicPage) return <PreferencesProvider key={userId} userId={userId}>{publicPage}</PreferencesProvider>
  return <PreferencesProvider key={userId} userId={userId}>
    <AppSurface user={user} busy={busy} notice={notice || resolved.denied} selected={selected} select={select} onReload={reload}
      login={login} exit={exit} openSettings={openSettings} onCreateProject={() => setCreateProject(true)}/>
    <CreateProjectLayer open={createProject} user={user} onClose={() => setCreateProject(false)} onDone={id => { void projectCreated(id) }}/>
    {layer.mounted && <SettingsDialog layer={layer.ref} initialTab={settings} onClose={closeSettings}/>}
  </PreferencesProvider>
}

function restoreSettingsFocus(previous: HTMLElement | null) {
  // 正在淡出的菜单项仍可能连接在 DOM，不能接收返回焦点。
  if (previous?.isConnected && !previous.closest('[inert], [role="menu"], .settings-dialog')) {
    previous.focus({ preventScroll: true })
    return
  }
  document.querySelector<HTMLElement>('[data-settings-trigger]')?.focus({ preventScroll: true })
}

type SurfaceProps = {
  user: User | null
  busy: boolean
  notice: string
  selected: string
  select: (value: string) => void
  onReload: () => Promise<User | null>
  login: ReturnType<typeof useSession>['login']
  exit: () => void
  openSettings: (tab?: SettingsTab) => void
  onCreateProject: () => void
}

function AppSurface({ user, busy, notice, selected, select, onReload, login, exit, openSettings, onCreateProject }: SurfaceProps) {
  const project = user?.projects.find(item => selected === user.user_id + '/' + item.project_id)
  if (user && project) {
    return <Workspace key={selected} user={user} project={project} notice={notice}
      onBack={() => select('')} onLogout={exit} onSettings={openSettings} onReload={onReload}
      onOpenAdmin={() => select(user.user_id + '/admin')} onOpenProject={pid => select(user.user_id + '/' + pid)} onCreateProject={onCreateProject}/>
  }
  if (user) {
    if (selected === user.user_id + '/admin') {
      return <AdminCenter user={user} onBack={() => select('')} onOpenProject={pid => select(user.user_id + '/' + pid)}
        onLogout={exit} onSettings={openSettings} notice={notice}/>
    }
    return <Home key={user.user_id} user={user} busy={busy} notice={notice}
      onLogout={exit} onOpen={select} onSettings={openSettings}
      onOpenAdmin={() => select(user.user_id + '/admin')} onCreateProject={onCreateProject}/>
  }
  return <main className="entry">
    <div className="login-stage">
      <section className="login-story">
        <Brand hero animated />
        <p className="login-lead">协作标注裁判文书，梳理法律论证结构。</p>
      </section>
      <div className="login-panel">
        <h2 className="login-form-title">登录</h2>
        <LoginForm busy={busy} onLogin={login} />
        <NoticeLine notice={notice}/>
        <Health />
      </div>
    </div>
  </main>
}

type LoginProps = {
  busy: boolean
  onLogin: (credentials: Credentials) => void
}

function LoginForm({ busy, onLogin }: LoginProps) {
  const [reset, change] = useState(false)
  const [pending, wait] = useState(false)
  const locked = busy || pending
  const [message, notify] = useState('')

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const credentials = { login: String(data.get('login')), password: String(data.get('password')) }
    notify('')
    if (reset) {
      if (credentials.password !== data.get('confirm')) return notify('两次密码输入不一致。')
      wait(true)
      void setPassword({ ...credentials, code: String(data.get('code')).trim() }).then(() => {
        change(false)
        notify('密码已设置，请用新密码登录。')
      }).catch(error => notify(error instanceof SessionError ? error.message : '未确认结果，请尝试登录或重新申请设置码。'))
        .finally(() => wait(false))
    } else onLogin(credentials)
    form.reset()
  }

  return (
    <div className="login-public">
      <form key={String(reset)} onSubmit={submit}>
      <input aria-label="账号" name="login" placeholder="账号" autoComplete="username" required maxLength={120} />
      <PasswordFields reset={reset} locked={locked} help={() => { change(true); notify('') }} />
      {message && <div role="status">{message}</div>}
      <LoginButton locked={locked} reset={reset} />
      {reset && <button className="quiet" type="button" disabled={locked}
        onClick={() => { change(false); notify('') }}>返回登录</button>}
      </form>
      {!reset && <LoginPublicMeta/>}
    </div>
  )
}

function LoginButton({ locked, reset }: { locked: boolean; reset: boolean }) {
  return <button disabled={locked}>{locked ? '请稍候…' : reset ? '保存新密码' : '登录'}<Icon name="进入"/></button>
}

function PasswordFields({ reset, locked, help }: { reset: boolean; locked: boolean; help: () => void }) {
  if (!reset) return <div className="password">
    <input aria-label="密码" name="password" placeholder="密码" type="password" autoComplete="current-password" required maxLength={1024} />
    <button className="quiet" type="button" disabled={locked} onClick={help} title="密码帮助">
      <Icon name="帮助"/>
    </button>
  </div>
  return <>
    <label>设置码<input name="code" type="password" placeholder="由管理员提供，15 分钟内有效" autoComplete="off" required maxLength={64} /></label>
    <label>新密码（至少 12 个字符）<input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={1024} /></label>
    <label>确认新密码<input name="confirm" type="password" autoComplete="new-password" required maxLength={1024} /></label>
  </>
}

type HomeProps = {
  user: User
  busy: boolean
  notice: string
  onLogout: () => void
  onOpen: (id: string) => void
  onSettings: (tab?: SettingsTab) => void
  onOpenAdmin: () => void
  onCreateProject: () => void
}

function homeSummary(user: User) {
  if (user.projects.length + user.classes.length === 0) return '暂无可访问的项目或班级'
  return '以下是你当前可进入的研究项目与教学班级。'
}

function HomeOverview({ user }: { user: User }) {
  return <section className="home-overview" aria-label="工作概览">
    <div className="home-overview-copy"><p className="home-overline">工作概览</p><p className="home-summary">{homeSummary(user)}</p></div>
    <dl className="home-stats">
      <div><dt>可进入项目</dt><dd>{user.projects.length}</dd></div>
      <div><dt>班级</dt><dd>{user.classes.length}</dd></div>
    </dl>
  </section>
}

function Home({ user, busy, notice, onLogout, onOpen, onSettings, onOpenAdmin, onCreateProject }: HomeProps) {
  const [selected, select] = useState('')
  if (selected === 'personal') return <PersonalAnnotations back={() => select('')} />
  const room = user.classes.find(item => item.class_id === selected)
  if (room) return <Practice room={room} user={user} notice={notice} back={() => select('')} logout={onLogout} onSettings={onSettings}/>
  return (
    <main className="home">
      <header className="identity">
        <Brand />
        <HomeActions user={user} busy={busy} onOpenAdmin={onOpenAdmin} onCreateProject={onCreateProject} onLogout={onLogout} onSettings={onSettings}/>
        </header>
      {notice && <div role="alert">{notice}</div>}
      <HomeOverview user={user} />
      <section>
        <h2>我的标注</h2>
        <button onClick={() => select('personal')}>新建标注或打开个人文书</button>
      </section>
      <HomeExtras user={user} onCreateProject={onCreateProject} />
      <Rooms user={user} busy={busy} onOpen={onOpen} onClass={select} />
      <Health />
    </main>
  )
}

function Rooms({ user, busy, onOpen, onClass }: Omit<HomeProps, 'onLogout' | 'notice' | 'onSettings' | 'onOpenAdmin' | 'onCreateProject'> & { onClass: (id: string) => void }) {
  return <div className="shelves">
    {user.projects.length + user.classes.length === 0 && <EmptyState title="暂无可访问的项目。" hint="请联系项目负责人，将你加入项目或班级后再回来查看。"/>}
    {user.projects.length > 0 && <section>
      <h2><Icon name="项目" size={19}/>我的项目</h2>
      <div className="shelf-list">{user.projects.map(project => (
        <article key={project.project_id}>
          <div className="shelf-title"><span className="shelf-icon"><Icon name="项目" size={18}/></span><strong>{project.name}</strong></div>
          <button className="quiet" disabled={busy}
            onClick={() => onOpen(user.user_id + '/' + project.project_id)}>进入项目<Icon name="进入" size={16}/></button>
        </article>
      ))}</div>
    </section>}
    {user.classes.length > 0 && <section>
      <h2><Icon name="班级管理" size={19}/>我的班级</h2>
      <div className="shelf-list">{user.classes.map(item => (
        <article key={item.class_id}>
          <div className="shelf-title"><span className="shelf-icon"><Icon name="班级管理" size={18}/></span>
            <div><strong>{item.name}</strong><small>授课教师 · {item.teacher}</small></div></div>
          <button className="quiet" disabled={busy} onClick={() => onClass(item.class_id)}>班级练习<Icon name="进入" size={16}/></button>
        </article>
      ))}</div>
    </section>}
  </div>
}

createRoot(document.getElementById('root')!).render(<ErrorBoundary><App /></ErrorBoundary>)
