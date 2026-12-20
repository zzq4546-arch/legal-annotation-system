import { useEffect, useState, type FormEvent } from 'react'
import { csrfToken, request, setPassword, type User } from '../src/session'
import { Brand } from '../src/Studio'
import { InvitePage } from './InvitePage'

function postJson(path: string, data: unknown) {
  return csrfToken().then(token => request(path, { method:'POST', headers:{ 'Content-Type':'application/json', 'X-CSRF-Token':token }, body: JSON.stringify(data) }))
}
export function ActivationPage() {
  const query = location.hash.includes('?') ? location.hash.slice(location.hash.indexOf('?')) : location.search
  const params = new URLSearchParams(query), login = params.get('login') || '', code = params.get('code') || ''
  const [password, setPw] = useState(''), [confirm, setConfirm] = useState(''), [message, setMessage] = useState(''), [busy, setBusy] = useState(false)
  async function submit(e: FormEvent) { e.preventDefault(); if (password !== confirm) { setMessage('两次密码输入不一致。'); return } if (password.length < 12) { setMessage('密码至少 12 位。'); return } setBusy(true); try { await setPassword({ login, code, password }); setMessage('密码已设置。现在可以使用新密码登录。') } catch (err:any) { setMessage(err?.message || '激活链接无效或已过期，请联系管理员重新生成。') } finally { setBusy(false) } }
  return <main className="entry"><div className="login-panel public-panel"><Brand/><h1>激活账号</h1><p>账号：{login || '未提供'}。请设置一个至少 12 位的个人密码；设置码只可使用一次。</p><form onSubmit={submit}><input aria-label="新密码" type="password" placeholder="设置个人密码（至少 12 位）" value={password} onChange={e=>setPw(e.target.value)} autoComplete="new-password" required/><input aria-label="确认新密码" type="password" placeholder="再次输入密码" value={confirm} onChange={e=>setConfirm(e.target.value)} autoComplete="new-password" required/><button type="submit" disabled={busy || !login || !code}>{busy ? '正在设置…' : '设置密码并激活'}</button></form>{message && <div role="status">{message}</div>}<p><a href="/">返回登录</a></p></div></main>
}
export function RegisterPage({ onBack }: { onBack: () => void }) {
  const [form, setForm] = useState<any>({ login:'', display_name:'', email:'', school:'', college:'', team:'', purpose:'' }), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false)
  const set = (k: string, v: string) => setForm((f: any) => ({ ...f, [k]: v }))
  async function submit(e: FormEvent) { e.preventDefault(); setBusy(true); setMsg(''); try { const r = await postJson('/public/registrations', form); if (r.ok) setMsg('申请已提交，请等待管理员审核。审核通过后管理员会向你提供一次性激活链接。'); else setMsg((await r.json().catch(()=>null))?.message || '提交未完成，请检查信息。') } catch { setMsg('网络异常，请稍后重试。') } finally { setBusy(false) } }
  return <main className="entry"><div className="login-panel public-panel"><Brand/><h1>申请账号</h1><p>当前服务于南京大学校内研究团队；提交后由管理员审核，未通过前不能访问研究数据。</p><form onSubmit={submit} className="public-form"><label>姓名或研究使用名称<input aria-label="姓名" required value={form.display_name} onChange={e=>set('display_name',e.target.value)}/></label><label>登录账号<input aria-label="登录账号" required placeholder="小写字母开头，3–64位" value={form.login} onChange={e=>set('login',e.target.value)}/></label><label>邮箱<input aria-label="邮箱" type="email" required value={form.email} onChange={e=>set('email',e.target.value)}/></label><label>学校 / 单位<input aria-label="学校或单位" value={form.school} onChange={e=>set('school',e.target.value)}/></label><label>学院<input aria-label="学院" value={form.college} onChange={e=>set('college',e.target.value)}/></label><label>课题组 / 研究团队<input aria-label="课题组" value={form.team} onChange={e=>set('team',e.target.value)}/></label><label>申请用途<textarea aria-label="申请用途" rows={3} required value={form.purpose} onChange={e=>set('purpose',e.target.value)}/></label><button type="submit" disabled={busy}>{busy ? '提交中…' : '提交注册申请'}</button></form>{msg && <div role="status">{msg}</div>}<p><button type="button" className="quiet" onClick={onBack}>返回登录</button></p></div></main>
}
type PublicConfig = {
  invitation_enabled: boolean
  registration_enabled: boolean
  maintenance: boolean
  login_notice: string
}

export function LoginPublicMeta({ signedIn = false }: { signedIn?: boolean }) {
  const [config, setConfig] = useState<PublicConfig | null>()
  useEffect(() => {
    const controller = new AbortController()
    request('/public/config', { signal: controller.signal })
      .then(r => r.ok ? r.json() : null)
      .then(setConfig)
      .catch(() => { if (!controller.signal.aborted) setConfig(null) })
    return () => controller.abort()
  }, [])
  if (config === undefined) return null
  if (!config) return signedIn ? null : <small role="status">暂时无法加载注册与邀请入口，请刷新重试。</small>
  if (config.maintenance) return signedIn ? null : <p className="login-notice" role="status">系统维护中，普通账号暂时无法访问项目。</p>
  const join = config.invitation_enabled && <a href="#/invite">使用邀请码</a>
  if (signedIn) return join || null
  return <>
    {(join || config.registration_enabled) && <div className="login-links">
      {join}
      {config.registration_enabled && <a href="#/register">申请账号</a>}
    </div>}
    {config.login_notice && <p className="login-notice">{config.login_notice}</p>}
  </>
}

// 只提取本站支持的邀请凭证，不跳转到粘贴的外部地址。
function inviteCode(input: string) {
  const value = input.trim()
  const path = value.includes('#') ? value.slice(value.indexOf('#') + 1) : value
  return /^(?:\/invite\/)?([a-f0-9]{64})$/i.exec(path)?.[1].toLowerCase()
}

function JoinProject({ signedIn }: { signedIn: boolean }) {
  const [error, setError] = useState('')
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const code = inviteCode(String(new FormData(e.currentTarget).get('code')))
    if (!code) return setError('请粘贴完整的项目邀请码或邀请链接。')
    location.hash = '/invite/' + code
  }
  return <main className="entry"><section className="login-panel public-panel">
    <h1>加入项目</h1>
    <form onSubmit={submit}>
      <label>项目邀请码<input name="code" placeholder="粘贴邀请码或邀请链接" autoComplete="off" required /></label>
      {error && <div role="alert">{error}</div>}
      <button>查看邀请</button>
    </form>
    <a href="#/">{signedIn ? '返回个人工作空间' : '返回登录'}</a>
  </section></main>
}

type PublicRouteProps = {
  user: User | null
  initializing: boolean
  onJoined: (projectId: string, userId: string) => Promise<void>
}

export function PublicRoute({ user, initializing, onJoined }: PublicRouteProps) {
  const hash = location.hash.startsWith('#/') ? location.hash.slice(1) : location.pathname
  const path = hash.split('?')[0]
  if (path === '/activate') return <ActivationPage/>
  if (path === '/register') return <RegisterPage onBack={() => { location.href = '/' }}/>
  if (path === '/invite' || path.startsWith('/invite/')) {
    const token = inviteCode(path)
    return token ? <InvitePage key={token} token={token} user={user} initializing={initializing} onJoined={onJoined}/> : <JoinProject signedIn={!!user}/>
  }
  return null
}
