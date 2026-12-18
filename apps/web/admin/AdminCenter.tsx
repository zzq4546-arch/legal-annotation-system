import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { User } from '../src/session'
import { csrfToken, request } from '../src/session'
import { Brand, Icon } from '../src/Studio'
import type { SettingsTab } from '../src/SettingsDialog'
import { NotificationBell } from './NotificationBell'

export async function adminApi<T = any>(path: string, options: { method?: string; data?: any; raw?: boolean } = {}): Promise<T> {
  const headers: Record<string,string> = {}
  if (options.method && options.method !== 'GET' && options.method !== 'HEAD') headers['X-CSRF-Token'] = await csrfToken()
  let body: any
  if (options.data instanceof FormData) body = options.data
  else if (options.data !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(options.data) }
  const res = await request(path, { method: options.method || 'GET', headers, body })
  if (!res.ok) {
    let message = res.status === 403 ? '当前账号没有此操作权限。' : '操作未完成，请稍后重试。'
    try { const j = await res.json(); if (j?.message) message = j.message } catch {}
    throw new Error(message)
  }
  if (options.raw) return res as T
  if (res.status === 204) return undefined as T
  // Spring 的 void 控制器返回 200 空正文；这类成功操作不能按 JSON 解析，否则会把已成功的操作显示为错误。
  const text = await res.text()
  if (!text) return undefined as T
  return JSON.parse(text) as T
}
export const roleName = (r?: string) => r === 'SUPER_ADMIN' ? '超级管理员' : r === 'ADMIN' ? '系统管理员' : '普通用户'
export const statusName = (s?: string) => ({ ACTIVE:'正常', PENDING:'待激活', DISABLED:'已停用' } as any)[s || ''] || s || '—'
export const projectStatusName = (s?: string) => ({ DRAFT:'筹备中', IN_PROGRESS:'进行中', PAUSED:'已暂停', COMPLETED:'已完成', ARCHIVED:'已归档', DELETED:'已删除' } as any)[s || ''] || s || '—'
export const capabilityName = (c: string) => ({ MANAGE_WORK:'项目负责人', ANNOTATE:'标注员', LEAD_REVIEW:'裁定者', EXPORT:'导出', TEACH:'教师', PUBLISH_EXAMPLES:'发布样例' } as any)[c] || c
export const CAPS = ['MANAGE_WORK','ANNOTATE','LEAD_REVIEW','EXPORT','TEACH','PUBLISH_EXAMPLES']
const fmt = (v?: string | null) => v ? new Date(v).toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' }) : '—'

export function Dialog({ title, children, onClose, wide=false }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', key)
    const prev = document.activeElement as HTMLElement | null
    ref.current?.querySelector<HTMLElement>('input,select,textarea,button')?.focus()
    return () => { document.removeEventListener('keydown', key); prev?.focus?.({ preventScroll: true }) }
  }, [onClose])
  return <div className="admin-overlay" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className={'admin-dialog ' + (wide ? 'wide' : '')} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
      <header><h2>{title}</h2><button type="button" className="quiet icon-button" aria-label="关闭对话框" onClick={onClose}><Icon name="关闭" size={18}/></button></header>
      <div className="dialog-body">{children}</div>
    </div>
  </div>
}
function ErrorLine({ error }: { error: string }) { return error ? <div className="form-error" role="alert">{error}</div> : null }
function Loading({ text = '正在加载…' }: { text?: string }) { return <div className="admin-loading" role="status">{text}</div> }
function Empty({ children }: { children: ReactNode }) { return <div className="admin-empty">{children}</div> }
function CopyBox({ label, value }: { label: string; value: string }) {
  const [done, setDone] = useState(false)
  return <div className="copy-box"><span>{label}</span><code>{value}</code><button type="button" className="quiet" onClick={() => { void navigator.clipboard?.writeText(value); setDone(true); setTimeout(() => setDone(false), 1500) }}>{done ? '已复制' : '复制'}</button></div>
}
function Tabs({ tabs, value, onChange }: { tabs: [string,string][]; value: string; onChange: (v: string) => void }) {
  return <div className="admin-tabs" role="tablist">{tabs.map(([id,label]) => <button type="button" role="tab" aria-selected={value === id} key={id} onClick={() => onChange(id)}>{label}</button>)}</div>
}

export function AdminCenter({ user, onBack, onOpenProject, onLogout, onSettings, notice }: {
  user: User; onBack: () => void; onOpenProject: (id: string) => void; onLogout: () => void; onSettings: (tab?: SettingsTab) => void; notice: string
}) {
  const [tab, setTab] = useState('overview')
  const nav: [string,string,string[][]][] = [
    ['概览', '系统概览', [['overview','系统概览']]],
    ['用户与权限', '用户管理', [['users','用户管理'],['registrations','注册申请'],['permissions','权限管理']]],
    ['项目管理', '项目管理', [['projects','全部项目']]],
    ['系统维护', '系统维护', [['audit','操作审计'],['access','特殊访问'],['runtime','运行状态'],['backups','备份管理'],['settings','系统设置']]],
  ]
  return <main className="admin-shell">
    <header className="admin-top"><Brand/><div className="admin-top-title"><strong>系统管理中心</strong><small>{roleName(user.system_role)} · {user.display_name || user.login}</small></div>
      <div className="actions"><NotificationBell/>
        <button type="button" className="quiet" onClick={onBack}><Icon name="返回" size={16}/>个人工作空间</button>
        <button type="button" className="quiet icon-button" data-settings-trigger aria-label="设置" onClick={() => onSettings('general')}><Icon name="设置" size={18}/></button>
        <button type="button" className="quiet" onClick={onLogout}><Icon name="退出" size={16}/>退出</button>
      </div>
    </header>
    {notice && <div role="alert">{notice}</div>}
    <div className="admin-layout">
      <aside className="admin-side" aria-label="管理中心导航">{nav.map(([group,,items]) => <div className="admin-nav-group" key={group}><p>{group}</p>{items.map(([id,label]) => <button type="button" key={id} className={tab === id ? 'active' : ''} aria-current={tab === id ? 'page' : undefined} onClick={() => setTab(id)}>{label}</button>)}</div>)}</aside>
      <section className="admin-content">
        {tab === 'overview' && <Overview go={setTab}/>}
        {tab === 'users' && <UsersView current={user}/>}
        {tab === 'registrations' && <Registrations/>}
        {tab === 'permissions' && <Permissions/>}
        {tab === 'projects' && <ProjectsView current={user} openProject={onOpenProject}/>}
        {tab === 'audit' && <Audit/>}
        {tab === 'access' && <SpecialAccess current={user}/>}
        {tab === 'runtime' && <Runtime/>}
        {tab === 'backups' && <Backups/>}
        {tab === 'settings' && <Settings user={user}/>}
      </section>
    </div>
  </main>
}

function Overview({ go }: { go: (t: string) => void }) {
  const [d, setD] = useState<any>(null), [err, setErr] = useState('')
  useEffect(() => { adminApi('/admin/overview').then(setD).catch(e => setErr(e.message)) }, [])
  if (err) return <ErrorLine error={err}/>; if (!d) return <Loading/>
  const projectCount = (d.projects || []).reduce((n: number, x: any) => n + x.count, 0)
  return <><div className="admin-heading"><h1>系统概览</h1><p>数据来自当前数据库与运行时，不混入教学数据；不展示研究正文。</p></div>
    <div className="metric-row">{[['用户总数',d.users.total,'users'],['正常账号',d.users.active,'users'],['待审核申请',d.pending_registrations,'registrations'],['待处理特殊访问',d.pending_special_access,'access'],['项目总数',projectCount,'projects'],['正式文书',d.documents,'projects'],['已定稿成果',d.final_results,'projects'],['未完成任务',d.open_tasks,'projects']].map(([label,value,target]) => <button type="button" className="metric" key={label} onClick={() => go(target as string)}><span>{label}</span><strong>{value}</strong></button>)}</div>
    <div className="admin-columns"><section className="panel"><h2>研究项目进度</h2>{d.progress?.length ? <table className="admin-table"><thead><tr><th>项目</th><th>状态</th><th>已完成 / 任务</th></tr></thead><tbody>{d.progress.map((p: any) => <tr key={p.name}><td>{p.name}</td><td>{projectStatusName(p.status)}</td><td>{p.finalized} / {p.total}</td></tr>)}</tbody></table> : <Empty>暂无项目。</Empty>}</section>
    <section className="panel"><h2>最近操作</h2>{d.recent_audit?.length ? <ul className="timeline">{d.recent_audit.map((a: any, i: number) => <li key={i}><strong>{a.action}</strong><span>{a.actor} · {fmt(a.occurred_at)}</span></li>)}</ul> : <Empty>暂无管理操作记录。</Empty>}</section></div>
    <p className="table-foot">统计口径：用户包含待激活与停用；项目不含已删除；正式文书为 documents 项目数；成果仅正式 final_results，不含教学练习。</p>
  </>
}

function UsersView({ current }: { current: User }) {
  const [data, setData] = useState<any>(null), [q, setQ] = useState(''), [status, setStatus] = useState(''), [role, setRole] = useState('')
  const [err, setErr] = useState(''), [detail, setDetail] = useState<any>(null), [createOpen, setCreateOpen] = useState(false), [importOpen, setImportOpen] = useState(false), [activation, setActivation] = useState<any>(null), [refresh, setRefresh] = useState(0)
  const [action, setAction] = useState<{ title: string; run: (value: string) => Promise<any>; needReason?: boolean; inputPlaceholder?: string } | null>(null), [editingDetail, setEditingDetail] = useState(false)
  useEffect(() => { const params = new URLSearchParams(); if (q) params.set('q', q); if (status) params.set('status', status); if (role) params.set('role', role); adminApi('/admin/users?' + params).then(setData).catch(e => setErr(e.message)) }, [q, status, role, refresh])
  async function openDetail(id: string) { try { setDetail(await adminApi('/admin/users/' + id)) } catch (e: any) { setErr(e.message) } }
  async function perform(path: string, opts: any = {}) { try { const r = await adminApi(path, opts); setErr(''); setRefresh(x => x + 1); await openDetail(detail.user.id); if (r?.activation_path) setActivation(r); return r } catch (e: any) { setErr(e.message) } }
  const superAdmin = current.system_role === 'SUPER_ADMIN'
  return <><div className="admin-heading"><h1>用户管理</h1><p>管理普通研究人员账号、系统身份与项目创建权限；账号状态与系统身份分开显示。</p></div>
    <div className="toolbar"><input type="search" aria-label="搜索用户" placeholder="搜索姓名、账号、邮箱、学院" value={q} onChange={e => setQ(e.target.value)}/>
      <select aria-label="筛选账号状态" value={status} onChange={e => setStatus(e.target.value)}><option value="">全部状态</option><option value="ACTIVE">正常</option><option value="PENDING">待激活</option><option value="DISABLED">已停用</option></select>
      <select aria-label="筛选系统身份" value={role} onChange={e => setRole(e.target.value)}><option value="">全部身份</option><option value="USER">普通用户</option><option value="ADMIN">系统管理员</option><option value="SUPER_ADMIN">超级管理员</option></select>
      <span className="grow"/><button type="button" className="quiet" onClick={() => setImportOpen(true)}>批量导入</button><button type="button" onClick={() => setCreateOpen(true)}><Icon name="用户" size={16}/>新建用户</button></div>
    <ErrorLine error={err}/>{!data ? <Loading/> : <>
      <div className="table-meta">共 {data.total} 个账号</div>
      <div className="table-scroll"><table className="admin-table"><thead><tr><th>姓名 / 账号</th><th>单位 / 学院 / 课题组</th><th>系统身份</th><th>项目创建</th><th>项目数</th><th>账号状态</th><th>最近登录</th><th>操作</th></tr></thead>
      <tbody>{data.items.map((u: any) => <tr key={u.id}><td><strong>{u.display_name || u.login}</strong><small>{u.login}{u.email ? ' · ' + u.email : ''}</small></td><td>{[u.school || '未填写', u.college, u.team].filter(Boolean).join(' / ')}</td><td>{roleName(u.system_role)}</td><td>{u.can_create_projects ? '已授权' : '未授权'}</td><td>{u.project_count}</td><td><span className={'status-dot ' + (u.account_status || '').toLowerCase()}>{statusName(u.account_status)}</span></td><td>{fmt(u.last_login_at)}</td><td><button type="button" className="link-button" onClick={() => void openDetail(u.id)}>详情</button></td></tr>)}</tbody></table></div>
      {!data.items.length && <Empty>没有符合条件的用户。</Empty>}</>}
    {createOpen && <CreateUser current={current} onClose={() => setCreateOpen(false)} onCreated={(r) => { setCreateOpen(false); setActivation(r); setRefresh(x => x + 1) }}/>}
    {importOpen && <ImportUsers onClose={() => setImportOpen(false)}/>}
    {activation && <Dialog title="账号激活链接（只显示一次）" onClose={() => setActivation(null)}><p>请将链接交给账号本人，由本人设置密码。系统不会再次展示完整凭证。</p><CopyBox label="激活链接" value={activation.activation_path}/><CopyBox label="一次性设置码" value={activation.activation_code}/><div className="dialog-actions"><button type="button" onClick={() => setActivation(null)}>我已妥善保存</button></div></Dialog>}
    {detail && <div className="side-drawer" role="dialog" aria-label="用户详情"><div className="drawer-inner"><header><h2>{detail.user.display_name || detail.user.login}</h2><button type="button" className="quiet icon-button" aria-label="关闭详情" onClick={() => setDetail(null)}><Icon name="关闭" size={18}/></button></header>
      <dl className="detail-list"><div><dt>登录账号</dt><dd>{detail.user.login}</dd></div><div><dt>系统身份</dt><dd>{roleName(detail.user.system_role)}</dd></div><div><dt>账号状态</dt><dd>{statusName(detail.user.account_status)}</dd></div><div><dt>邮箱</dt><dd>{detail.user.email || '未填写'}</dd></div><div><dt>单位 / 学院 / 课题组</dt><dd>{[detail.user.school, detail.user.college, detail.user.team].filter(Boolean).join(' / ') || '未填写'}</dd></div><div><dt>项目创建权限</dt><dd>{detail.user.can_create_projects ? '已授权' : '未授权'}</dd></div><div><dt>最近登录</dt><dd>{fmt(detail.user.last_login_at)}</dd></div></dl>
      <div className="detail-actions"><button type="button" className="quiet" onClick={() => setEditingDetail(true)}>编辑资料</button><button type="button" className="quiet" onClick={() => setAction({ title: detail.user.can_create_projects ? '收回项目创建权限' : '授予项目创建权限', needReason: true, inputPlaceholder: '填写操作原因', run: (reason: string) => adminApi('/admin/users/' + detail.user.id + '/project-creator', { method: 'PUT', data: { allowed: !detail.user.can_create_projects, reason } }) })}>{detail.user.can_create_projects ? '收回项目创建权限' : '授予项目创建权限'}</button>
        {detail.user.account_status === 'DISABLED' ? <button type="button" className="quiet" onClick={() => void perform('/admin/users/' + detail.user.id + '/enable', { method: 'POST', data: {} })}>恢复账号</button> : <button type="button" className="quiet danger-text" onClick={() => setAction({ title: '停用账号', needReason: true, inputPlaceholder: '填写停用原因', run: (reason: string) => adminApi('/admin/users/' + detail.user.id + '/disable', { method: 'POST', data: { reason } }) })}>停用账号</button>}
        <button type="button" className="quiet" onClick={() => setAction({ title: '重置密码并生成一次性设置码', needReason: true, inputPlaceholder: '填写重置原因', run: async (reason: string) => { const r = await adminApi('/admin/users/' + detail.user.id + '/reset-password', { method: 'POST', data: { reason: reason || '管理员重置' } }); setActivation(r); return r } })}>重置密码</button>
        <button type="button" className="quiet" onClick={() => void perform('/admin/users/' + detail.user.id + '/revoke-sessions', { method: 'POST' })}>结束全部登录会话</button>
        {superAdmin && detail.user.id !== current.user_id && <button type="button" className="quiet" onClick={() => setAction({ title: '修改系统身份', needReason: true, inputPlaceholder: '填写原因；当前候选：USER / ADMIN', run: (reason: string) => adminApi('/admin/users/' + detail.user.id + '/role', { method: 'PUT', data: { system_role: detail.user.system_role === 'ADMIN' ? 'USER' : 'ADMIN', reason } }) })}>切换为{roleName(detail.user.system_role === 'ADMIN' ? 'USER' : 'ADMIN')}</button>}
      </div>
      <h3>所属项目（仅元数据）</h3>{detail.projects.length ? <ul className="plain-list">{detail.projects.map((p: any) => <li key={p.project_id}><strong>{p.name}</strong><small>{projectStatusName(p.status)} · {(p.capabilities || []).map(capabilityName).join('、') || '无角色'}</small></li>)}</ul> : <Empty>尚未加入项目。</Empty>}
      <h3>管理记录</h3>{detail.events.length ? <ul className="plain-list">{detail.events.map((e: any, i: number) => <li key={i}><strong>{e.action}</strong><small>{fmt(e.occurred_at)} {e.reason || ''}</small></li>)}</ul> : <Empty>暂无管理记录。</Empty>}
      </div></div>}
    {action && <ActionDialog title={action.title} needReason={action.needReason} placeholder={action.inputPlaceholder} onClose={() => setAction(null)} onConfirm={async (value) => { const r = await action.run(value); setAction(null); setRefresh(x => x + 1); if (r?.activation_path) setActivation(r) }}/>}{editingDetail && detail && <EditUser target={detail.user} onClose={() => setEditingDetail(false)} onSaved={async () => { setEditingDetail(false); setRefresh(x => x + 1); await openDetail(detail.user.id) }}/>}
  </>
}

export function ActionDialog({ title, children, needReason, placeholder, onClose, onConfirm }: { title: string; children?: ReactNode; needReason?: boolean; placeholder?: string; onClose: () => void; onConfirm: (value: string) => Promise<void> }) {
  const [value, setValue] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('')
  async function submit() { if (needReason && !value.trim()) { setErr('请填写说明。'); return } setBusy(true); try { await onConfirm(value); } catch (e: any) { setErr(e.message); setBusy(false) } }
  return <Dialog title={title} onClose={onClose}>{children}{needReason && <label className="field"><span>{placeholder || '说明'}</span><textarea aria-label="操作说明" rows={3} value={value} onChange={e => setValue(e.target.value)} autoFocus/></label>}<ErrorLine error={err}/><div className="dialog-actions"><button type="button" className="quiet" onClick={onClose} disabled={busy}>取消</button><button type="button" onClick={() => void submit()} disabled={busy}>{busy ? '处理中…' : '确认'}</button></div></Dialog>
}

function CreateUser({ current, onClose, onCreated }: { current: User; onClose: () => void; onCreated: (r: any) => void }) {
  const [form, setForm] = useState<any>({ display_name:'', login:'', email:'', school:'南京大学', college:'', team:'', system_role:'USER', can_create_projects:false }), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }))
  async function submit() { setBusy(true); setErr(''); try { const r = await adminApi('/admin/users', { method:'POST', data: form }); onCreated(r) } catch (e: any) { setErr(e.message); setBusy(false) } }
  return <Dialog title="新建用户" onClose={onClose}><div className="form-grid"><label className="field"><span>姓名 *</span><input value={form.display_name} onChange={e => set('display_name', e.target.value)} required/></label><label className="field"><span>登录账号 *</span><input aria-label="登录账号" value={form.login} onChange={e => set('login', e.target.value)} placeholder="小写字母开头，3–64位" required/></label><label className="field"><span>邮箱 *</span><input type="email" value={form.email} onChange={e => set('email', e.target.value)} required/></label><label className="field"><span>学校 / 单位</span><input value={form.school} onChange={e => set('school', e.target.value)}/></label><label className="field"><span>学院</span><input value={form.college} onChange={e => set('college', e.target.value)}/></label><label className="field"><span>课题组 / 研究团队</span><input value={form.team} onChange={e => set('team', e.target.value)}/></label>{current.system_role === 'SUPER_ADMIN' && <label className="field"><span>系统身份</span><select value={form.system_role} onChange={e => set('system_role', e.target.value)}><option value="USER">普通用户</option><option value="ADMIN">系统管理员</option></select></label>}<label className="check"><input type="checkbox" checked={form.can_create_projects} onChange={e => set('can_create_projects', e.target.checked)}/>初始授予项目创建权限</label></div><ErrorLine error={err}/><div className="dialog-actions"><button type="button" className="quiet" onClick={onClose} disabled={busy}>取消</button><button type="button" onClick={() => void submit()} disabled={busy}>{busy ? '创建中…' : '创建待激活账号'}</button></div></Dialog>
}

function EditUser({ target, onClose, onSaved }: { target: any; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<any>({ display_name: target.display_name || '', email: target.email || '', school: target.school || '', college: target.college || '', team: target.team || '', reason: '' })
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const set = (k: string, v: string) => setForm((f: any) => ({ ...f, [k]: v }))
  async function save() {
    if (!form.display_name.trim()) { setErr('姓名不能为空。'); return }
    setBusy(true); setErr('')
    try { await adminApi('/admin/users/' + target.id, { method: 'PUT', data: { ...form } }); onSaved() }
    catch (e: any) { setErr(e.message || '保存资料失败'); setBusy(false) }
  }
  return <Dialog title={'编辑资料：' + (target.login || '')} onClose={onClose}>
    <div className="form-grid">
      <label className="field"><span>姓名 *</span><input aria-label="资料姓名" value={form.display_name} onChange={e => set('display_name', e.target.value)} maxLength={120}/></label>
      <label className="field"><span>邮箱</span><input aria-label="资料邮箱" type="email" value={form.email} onChange={e => set('email', e.target.value)} maxLength={200}/></label>
      <label className="field"><span>学校 / 单位</span><input aria-label="资料学校" value={form.school} onChange={e => set('school', e.target.value)} maxLength={200}/></label>
      <label className="field"><span>学院</span><input aria-label="资料学院" value={form.college} onChange={e => set('college', e.target.value)} maxLength={200}/></label>
      <label className="field"><span>课题组 / 研究团队</span><input aria-label="资料课题组" value={form.team} onChange={e => set('team', e.target.value)} maxLength={200}/></label>
      <label className="field full"><span>修改原因（写入管理审计）</span><input aria-label="资料修改原因" value={form.reason} onChange={e => set('reason', e.target.value)} maxLength={500}/></label>
    </div>
    {err && <div className="form-error" role="alert">{err}</div>}
    <div className="dialog-actions"><button type="button" className="quiet" onClick={onClose} disabled={busy}>取消</button><button type="button" onClick={() => void save()} disabled={busy}>{busy ? '保存中…' : '保存资料'}</button></div>
  </Dialog>
}

function ImportUsers({ onClose }: { onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null), [plan, setPlan] = useState<any>(null), [result, setResult] = useState<any>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  async function preflight() { if (!file) { setErr('请选择 CSV 文件。'); return } setBusy(true); setErr(''); try { const fd = new FormData(); fd.set('file', file); setPlan(await adminApi('/admin/users/imports/preflight', { method:'POST', data: fd })) } catch (e: any) { setErr(e.message) } finally { setBusy(false) } }
  async function commit() { setBusy(true); try { setResult(await adminApi('/admin/users/imports/' + plan.id + '/commit', { method:'POST', data: {} })) } catch (e: any) { setErr(e.message) } finally { setBusy(false) } }
  return <Dialog title="批量创建用户" onClose={onClose} wide><div className="toolbar"><button type="button" className="quiet" onClick={async () => { const res = await adminApi('/admin/users/import-template', { raw:true }) as unknown as Response; const blob = await res.blob(); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'users-template.csv'; a.click(); URL.revokeObjectURL(url) }}>下载 CSV 模板</button><input type="file" aria-label="选择批量导入文件" accept=".csv,text/csv" onChange={e => { setFile(e.target.files?.[0] || null); setPlan(null); setResult(null) }}/><button type="button" onClick={() => void preflight()} disabled={busy}>开始预检</button></div><p className="table-foot">模板字段：姓名、登录名、邮箱、学校、学院、课题组。仅创建普通用户，不会赋予系统管理员身份。当前仅支持 UTF-8 CSV（不是 .xlsx 工作簿）；用 Excel 编辑后请选择“CSV UTF-8（逗号分隔）”另存再上传。</p><ErrorLine error={err}/>
    {plan && !result && <><div className="table-meta">共 {plan.rows.length} 行，可导入 {plan.ready} 行，有错误 {plan.errors} 行</div><div className="table-scroll"><table className="admin-table"><thead><tr><th>行</th><th>姓名</th><th>登录名</th><th>邮箱</th><th>预检结果</th></tr></thead><tbody>{plan.rows.map((r: any) => <tr key={r.line} className={r.errors.length ? 'row-error' : ''}><td>{r.line}</td><td>{r.display_name || '—'}</td><td>{r.login || '—'}</td><td>{r.email || '—'}</td><td>{r.errors.length ? r.errors.join('；') : '通过'}</td></tr>)}</tbody></table></div><div className="dialog-actions"><button type="button" className="quiet" onClick={onClose}>取消</button><button type="button" onClick={() => void commit()} disabled={busy || plan.ready === 0}>{busy ? '导入中…' : '确认导入 ' + plan.ready + ' 个账号'}</button></div></>}
    {result && <><h3>导入结果</h3><p>已创建 {result.created.length} 个账号，跳过 {result.skipped.length} 行。激活链接只显示一次，请立即复制并分别交给本人。</p><div className="result-links">{result.created.map((r: any) => <div key={r.user_id}><strong>{r.login}</strong><CopyBox label="激活链接" value={r.activation_path}/></div>)}</div>{result.skipped.length > 0 && <><h4>未导入记录</h4><ul className="plain-list">{result.skipped.map((s: any) => <li key={s.line}><strong>第 {s.line} 行 · {s.login || '—'}</strong><small>{s.errors.join('；')}</small></li>)}</ul></>}<div className="dialog-actions"><button type="button" onClick={onClose}>完成</button></div></>}
  </Dialog>
}

function Registrations() {
  const [data, setData] = useState<any>(null), [status, setStatus] = useState('PENDING'), [err, setErr] = useState(''), [activation, setActivation] = useState<any>(null), [reject, setReject] = useState<any>(null), [refresh, setRefresh] = useState(0)
  useEffect(() => { adminApi('/admin/registrations?status=' + status).then(setData).catch(e => setErr(e.message)) }, [status, refresh])
  async function approve(id: string) { try { const r = await adminApi('/admin/registrations/' + id + '/approve', { method:'POST', data:{} }); setActivation(r); setRefresh(x => x + 1) } catch (e: any) { setErr(e.message) } }
  return <><div className="admin-heading"><h1>注册申请</h1><p>自主注册须经管理员审核，审核通过后生成一次性激活链接；待审核阶段不能访问任何项目数据。</p></div><Tabs value={status} onChange={setStatus} tabs={[['PENDING','待审核'],['APPROVED','已通过'],['REJECTED','已驳回'],['','全部']]}/><ErrorLine error={err}/>
    {!data ? <Loading/> : <div className="table-scroll"><table className="admin-table"><thead><tr><th>申请人</th><th>拟用账号</th><th>邮箱</th><th>单位 / 学院 / 团队</th><th>用途</th><th>状态</th><th>提交时间</th><th>操作</th></tr></thead><tbody>{data.items.map((r: any) => <tr key={r.id}><td><strong>{r.display_name}</strong></td><td>{r.login}</td><td>{r.email}</td><td>{[r.school,r.college,r.team].filter(Boolean).join(' / ')}</td><td className="wrap-cell">{r.purpose}</td><td>{({PENDING:'待审核',APPROVED:'已通过',REJECTED:'已驳回'} as any)[r.status]}</td><td>{fmt(r.created_at)}</td><td>{r.status === 'PENDING' ? <><button type="button" onClick={() => void approve(r.id)}>通过</button><button type="button" className="quiet" onClick={() => setReject(r)}>驳回</button></> : <span className="muted">{r.reason || '—'}</span>}</td></tr>)}</tbody></table></div>}
    {!data?.items.length && <Empty>暂无注册申请。</Empty>}
    {activation && <Dialog title="注册申请已通过" onClose={() => setActivation(null)}><p>请把一次性激活链接交给申请人本人；链接只显示一次。</p><CopyBox label="激活链接" value={activation.activation_path}/><CopyBox label="设置码" value={activation.activation_code}/><div className="dialog-actions"><button type="button" onClick={() => setActivation(null)}>完成</button></div></Dialog>}
    {reject && <ActionDialog title="驳回注册申请" needReason placeholder="填写驳回原因" onClose={() => setReject(null)} onConfirm={async value => { await adminApi('/admin/registrations/' + reject.id + '/reject', { method:'POST', data:{ reason:value } }); setReject(null); setRefresh(x=>x+1) }}/>}
  </>
}

function Permissions() {
  const [data, setData] = useState<any>(null), [err, setErr] = useState(''), [reject, setReject] = useState<any>(null), [refresh, setRefresh] = useState(0), [users, setUsers] = useState<any>(null)
  useEffect(() => { adminApi('/admin/project-creator-requests').then(setData).catch(e => setErr(e.message)); adminApi('/admin/users?limit=100').then(setUsers).catch(()=>{}) }, [refresh])
  async function approve(id: string) { try { await adminApi('/admin/project-creator-requests/' + id + '/approve', { method:'POST', data:{} }); setRefresh(x=>x+1) } catch (e: any) { setErr(e.message) } }
  return <><div className="admin-heading"><h1>权限管理</h1><p>项目创建权限是可独立授予和收回的普通能力，不赋予系统管理身份。</p></div><ErrorLine error={err}/>
    {!data ? <Loading/> : <><h2>项目创建权限申请</h2><div className="table-scroll"><table className="admin-table"><thead><tr><th>申请人</th><th>单位 / 学院</th><th>申请原因</th><th>状态</th><th>提交时间</th><th>操作</th></tr></thead><tbody>{data.items.map((r: any) => <tr key={r.id}><td><strong>{r.display_name}</strong><small>{r.login}</small></td><td>{r.college || '—'}</td><td className="wrap-cell">{r.reason}</td><td>{({PENDING:'待审核',APPROVED:'已批准',REJECTED:'已驳回'} as any)[r.status]}</td><td>{fmt(r.created_at)}</td><td>{r.status === 'PENDING' ? <><button type="button" onClick={() => void approve(r.id)}>批准</button><button type="button" className="quiet" onClick={() => setReject(r)}>驳回</button></> : <span className="muted">{r.decision_reason || '—'}</span>}</td></tr>)}</tbody></table></div>{!data.items.length && <Empty>暂无权限申请。</Empty>}</>}
    {users && <><h2>已获项目创建权限的用户</h2><div className="chip-list">{users.items.filter((u:any)=>u.can_create_projects).map((u:any)=><span className="plain-chip" key={u.id}>{u.display_name}（{u.login}）</span>)}{users.items.filter((u:any)=>u.can_create_projects).length===0 && <span className="muted">暂无</span>}</div></>}
    {reject && <ActionDialog title="驳回权限申请" needReason placeholder="填写原因" onClose={() => setReject(null)} onConfirm={async value => { await adminApi('/admin/project-creator-requests/' + reject.id + '/reject', { method:'POST', data:{ reason:value } }); setReject(null); setRefresh(x=>x+1) }}/>}
  </>
}

export function ProjectWizard({ mode, current, onClose, onDone }: { mode: 'admin' | 'user'; current: User; onClose: () => void; onDone: (projectId: string) => void }) {
  const [step, setStep] = useState(0), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const [form, setForm] = useState<any>({ name:'', code:'', description:'', project_type:'RESEARCH', college: current.college || '', team: current.team || '', owner_login: '', expected_end: '' })
  const [members, setMembers] = useState<any[]>([]), [mLogin, setMLogin] = useState(''), [mCaps, setMCaps] = useState<string[]>(['ANNOTATE'])
  const set = (k: string, v: any) => setForm((f: any) => ({ ...f, [k]: v }))
  function validate0() { if (!form.name.trim()) return '请填写项目名称。'; if (mode === 'admin' && !form.owner_login.trim()) return '请填写项目负责人登录账号。'; return '' }
  function addMember() { if (!mLogin.trim()) return; if (members.some(m => m.login === mLogin.trim().toLowerCase())) { setErr('成员已在列表中。'); return } setMembers(v => [...v, { login: mLogin.trim().toLowerCase(), capabilities: [...mCaps] }]); setMLogin(''); setErr('') }
  async function submit() { setBusy(true); setErr(''); let projectId = ''
    try {
      const payload: any = { name: form.name, description: form.description, project_type: form.project_type, college: form.college, team: form.team }
      if (form.code.trim()) payload.code = form.code.trim(); if (form.expected_end) payload.expected_end = form.expected_end
      if (mode === 'admin') payload.owner_login = form.owner_login.trim()
      const created = await adminApi('/projects', { method:'POST', data: payload }); projectId = created.project_id
      /* 管理员创建项目时不再通过后台接口代授项目角色：负责人角色由创建接口只给 owner，其他成员由负责人在项目内配置。 */
      for (const m of members) {
        if (mode === 'admin') { /* 成员角色由项目负责人配置 */ }
        else { const token = await csrfToken(); const r = await request('/projects/' + projectId + '/members', { method:'PUT', headers:{ 'Content-Type':'application/json', 'X-CSRF-Token':token }, body: JSON.stringify({ login:m.login, previous:[], capabilities:m.capabilities }) }); if (!r.ok) throw new Error('成员 ' + m.login + ' 添加失败：' + ((await r.json().catch(()=>null))?.message || '请核对账号是否存在并已激活')) }
      }
      await adminApi('/projects/' + projectId + '/start', { method:'POST', data:{} })
      onDone(projectId)
    } catch (e: any) { setErr(e.message + (projectId ? '（项目已创建为筹备中，可在项目列表继续配置）' : '')); setBusy(false) }
  }
  const steps = ['基本信息','研究规范','成员配置','文书准备','确认启动']
  return <Dialog title="创建研究项目" onClose={onClose} wide>
    <div className="wizard-steps" role="list">{steps.map((s,i)=><div key={s} role="listitem" className={i===step?'current':i<step?'done':''}><span>{i+1}</span>{s}</div>)}</div>
    <ErrorLine error={err}/>
    {step===0 && <div className="form-grid"><label className="field"><span>项目名称 *</span><input aria-label="项目名称" value={form.name} onChange={e=>set('name',e.target.value)} maxLength={120}/></label><label className="field"><span>项目编号（可自动生成）</span><input aria-label="项目编号" value={form.code} onChange={e=>set('code',e.target.value.toUpperCase())} maxLength={32}/></label><label className="field"><span>项目类型</span><select aria-label="项目类型" value={form.project_type} onChange={e=>set('project_type',e.target.value)}><option value="RESEARCH">研究项目</option><option value="TEACHING">教学项目</option></select></label><label className="field"><span>所属学院</span><input value={form.college} onChange={e=>set('college',e.target.value)}/></label><label className="field"><span>课题组 / 研究团队</span><input value={form.team} onChange={e=>set('team',e.target.value)}/></label>{mode==='admin' && <label className="field"><span>项目负责人登录账号 *</span><input aria-label="项目负责人账号" value={form.owner_login} onChange={e=>set('owner_login',e.target.value)} placeholder="已有且已激活的账号"/></label>}<label className="field"><span>预计完成日期（可选）</span><input type="date" value={form.expected_end} onChange={e=>set('expected_end',e.target.value)}/></label><label className="field full"><span>项目说明</span><textarea rows={2} value={form.description} onChange={e=>set('description',e.target.value)}/></label></div>}
    {step===1 && <div className="rule-preview"><h3>标准研究规范 · v1.2</h3><p>本系统采用固定的正式标注指南模板，普通用户不能随意修改已经确认的研究规则。</p><ul><li>双人独立切分，提交前互不交流；严格超过 80% 后才由主裁统一切分，恰好 80% 不通过。</li><li>命题：SF、GF、SM、SM-C、GM 及其细分；非命题：IS、AS、SS、JG、JD、Non-O。</li><li>非命题不能进入关系；支持 S、反对 A、组合 J、匹配 M、同一 I，支持嵌套与多参数校验。</li><li>由主裁主动完成分阶段裁定并签发，成果只读、保留完整来源。</li></ul><p className="muted">选择后系统会为新项目发布 v1.2 指南版本；如需更新指南，应在项目内发布新版本，不改写既有任务。</p></div>}
    {step===2 && mode==='admin' && <p>项目创建后由项目负责人在工作空间“成员权限”或邀请链接中加入成员。系统管理员创建项目时不会自动获得项目角色，也不能代授成员身份；负责人创建后自动拥有管理角色。</p>}{step===2 && mode!=='admin' && <><p>添加已有且已激活的账号；也可创建项目后通过邀请链接加入。项目角色彼此独立，不能超出邀请/负责人自身权限。</p><div className="inline-add"><input aria-label="成员登录账号" placeholder="已有账号登录名" value={mLogin} onChange={e=>setMLogin(e.target.value)}/><div className="cap-checks">{CAPS.filter(c=>c!=='PUBLISH_EXAMPLES').map(c=><label key={c} className="check"><input type="checkbox" checked={mCaps.includes(c)} onChange={e=>setMCaps(v=>e.target.checked?[...v,c]:v.filter(x=>x!==c))}/>{capabilityName(c)}</label>)}</div><button type="button" className="quiet" onClick={addMember}>加入列表</button></div>{members.length ? <ul className="plain-list">{members.map((m,i)=><li key={m.login}><strong>{m.login}</strong><small>{m.capabilities.map(capabilityName).join('、')}</small><button type="button" className="link-button" onClick={()=>setMembers(v=>v.filter((_,j)=>j!==i))}>移除</button></li>)}</ul> : <Empty>暂无其他成员；项目负责人会自动加入并拥有管理权限。</Empty>}</>}
    {step===3 && <div className="rule-preview"><h3>文书准备</h3><p>项目启动后将进入正式研究工作台，可通过“文书导入”使用现有 TXT / PDF / DOCX / 批量导入、自动提取候选与人工范围校正能力。</p><p>为保护原始材料，创建向导暂不绕过现有预检/冻结流程直接写入文书；你可以在启动后的项目工作区完成导入和分派。</p><p className="muted">文书数量：0（项目尚未启动，当前无正式研究记录）。</p></div>}
    {step===4 && <div className="confirm-summary"><h3>确认创建并启动项目</h3><dl className="detail-list"><div><dt>项目名称</dt><dd>{form.name}</dd></div><div><dt>类型</dt><dd>{form.project_type === 'TEACHING' ? '教学项目' : '研究项目'}</dd></div><div><dt>负责人</dt><dd>{mode === 'admin' ? form.owner_login : (current.display_name || current.login)}</dd></div><div><dt>研究规范</dt><dd>v1.2 标准模板（固定规则，不可随意更改）</dd></div><div><dt>拟添加成员</dt><dd>{members.length ? members.map(m=>m.login).join('、') : '仅项目负责人'}</dd></div><div><dt>启动状态</dt><dd>筹备中 → 进行中</dd></div></dl><p className="muted">正式研究中的切分、裁定、定稿与来源规则保持原有约束。项目启动后可在项目内暂停、移交、归档或通过邀请添加成员。</p></div>}
    <div className="dialog-actions"><button type="button" className="quiet" onClick={onClose} disabled={busy}>取消</button>{step>0 && <button type="button" className="quiet" onClick={()=>setStep(s=>s-1)} disabled={busy}>上一步</button>}{step<4 ? <button type="button" onClick={()=>{ if(step===0){ const e=validate0(); if(e){setErr(e); return} } if(step===2 && mLogin.trim()) addMember(); setErr(''); setStep(s=>s+1) }}>下一步</button> : <button type="button" onClick={()=>void submit()} disabled={busy}>{busy ? '创建并启动中…' : '确认创建并启动'}</button>}</div>
  </Dialog>
}

function ProjectsView({ current, openProject }: { current: User; openProject: (id: string) => void }) {
  const [data, setData] = useState<any>(null), [q, setQ] = useState(''), [status, setStatus] = useState(''), [type, setType] = useState(''), [err, setErr] = useState(''), [detail, setDetail] = useState<any>(null), [wizard, setWizard] = useState(false), [refresh, setRefresh] = useState(0)
  const [action, setAction] = useState<{ title: string; needReason?: boolean; run: (v: string) => Promise<any>; hint?: string } | null>(null)
  const [memberOpen, setMemberOpen] = useState(false), [mLogin, setMLogin] = useState(''), [mCaps, setMCaps] = useState<string[]>(['ANNOTATE'])
  useEffect(() => { const p = new URLSearchParams(); if(q)p.set('q',q); if(status)p.set('status',status); if(type)p.set('type',type); adminApi('/admin/projects?'+p).then(setData).catch(e=>setErr(e.message)) }, [q,status,type,refresh])
  async function loadDetail(id: string) { try { setDetail(await adminApi('/admin/projects/' + id)) } catch (e:any) { setErr(e.message) } }
  const canManage = (pid: string) => Boolean(current.projects.find(p => p.project_id === pid)?.capabilities.includes('MANAGE_WORK'))
  async function act(path: string, opts: any, reloadId?: string) { try { await adminApi(path, opts); setErr(''); setRefresh(x=>x+1); if (reloadId) await loadDetail(reloadId); else if (detail) await loadDetail(detail.project.project_id); return true } catch (e:any) { setErr(e.message); return false } }
  async function addMember() { if (!detail || !mLogin.trim()) return; try { await adminApi('/admin/projects/' + detail.project.project_id + '/members', { method:'PUT', data:{ login:mLogin.trim(), capabilities:mCaps } }); setMemberOpen(false); setMLogin(''); await loadDetail(detail.project.project_id) } catch (e:any) { setErr(e.message) } }
  return <><div className="admin-heading"><h1>项目管理</h1><p>项目列表仅展示管理元数据和数量，不包含研究正文、草稿或未公开裁定意见。</p></div><div className="toolbar"><input type="search" aria-label="搜索项目" placeholder="搜索项目名称、编号或负责人" value={q} onChange={e=>setQ(e.target.value)}/><select aria-label="筛选项目状态" value={status} onChange={e=>setStatus(e.target.value)}><option value="">全部状态</option>{['DRAFT','IN_PROGRESS','PAUSED','COMPLETED','ARCHIVED'].map(s=><option value={s} key={s}>{projectStatusName(s)}</option>)}</select><select aria-label="筛选项目类型" value={type} onChange={e=>setType(e.target.value)}><option value="">全部类型</option><option value="RESEARCH">研究项目</option><option value="TEACHING">教学项目</option></select><span className="grow"/><button type="button" onClick={()=>setWizard(true)}><Icon name="项目" size={16}/>新建项目</button></div><ErrorLine error={err}/>
    {!data ? <Loading/> : <div className="table-scroll"><table className="admin-table"><thead><tr><th>项目名称 / 编号</th><th>类型</th><th>负责人</th><th>学院 / 团队</th><th>成员</th><th>文书</th><th>定稿</th><th>状态</th><th>最近活动</th><th>操作</th></tr></thead><tbody>{data.items.map((p:any)=><tr key={p.project_id}><td><strong>{p.name}</strong><small>{p.code}</small></td><td>{p.project_type==='TEACHING'?'教学':'研究'}</td><td>{p.owner_name || p.owner_login || '未设置'}</td><td>{[p.college,p.team].filter(Boolean).join(' / ') || '—'}</td><td>{p.member_count}</td><td>{p.document_count}</td><td>{p.final_count}</td><td><span className={'status-badge ' + p.status.toLowerCase()}>{projectStatusName(p.status)}</span></td><td>{fmt(p.last_activity)}</td><td><button type="button" className="link-button" onClick={()=>void loadDetail(p.project_id)}>管理</button></td></tr>)}</tbody></table></div>}
    {!data?.items.length && <Empty>没有符合条件的项目。</Empty>}
    {wizard && <ProjectWizard mode="admin" current={current} onClose={()=>setWizard(false)} onDone={id=>{ setWizard(false); setRefresh(x=>x+1); void loadDetail(id) }}/>}
    {detail && <div className="side-drawer wide-drawer" role="dialog" aria-label="项目详情"><div className="drawer-inner"><header><h2>{detail.project.name}</h2><button type="button" className="quiet icon-button" aria-label="关闭项目详情" onClick={()=>setDetail(null)}><Icon name="关闭" size={18}/></button></header>
      <dl className="detail-list"><div><dt>编号</dt><dd>{detail.project.code}</dd></div><div><dt>类型 / 状态</dt><dd>{detail.project.project_type==='TEACHING'?'教学项目':'研究项目'} · {projectStatusName(detail.project.status)}</dd></div><div><dt>负责人</dt><dd>{detail.project.owner_name || detail.project.owner_login || '未设置'}</dd></div><div><dt>学院 / 团队</dt><dd>{[detail.project.college,detail.project.team].filter(Boolean).join(' / ') || '—'}</dd></div><div><dt>说明</dt><dd>{detail.project.description || '—'}</dd></div><div><dt>业务数量（仅元数据）</dt><dd>成员 {detail.members.length} · 文书 {detail.counts.drafts !== undefined ? detail.project.document_count : 0} · 草稿 {detail.counts.drafts} · 提交 {detail.counts.submissions} · 未完成任务 {detail.counts.open_tasks} · 待解决阻塞 {detail.counts.blocking_issues}</dd></div><div><dt>指南版本</dt><dd>{detail.guide?.version || 'v1.2'}</dd></div></dl>
      <div className="detail-actions">
        {detail.project.status==='DRAFT' && <button type="button" onClick={()=>void act('/projects/'+detail.project.project_id+'/start',{method:'POST',data:{}})}>启动项目</button>}
        {detail.project.status==='IN_PROGRESS' && <button type="button" className="quiet" onClick={()=>setAction({title:'暂停项目',needReason:true,hint:'暂停将阻止新的保存与提交，已保存草稿和成果全部保留。',run: async reason=>{ await act('/projects/'+detail.project.project_id+'/pause',{method:'POST',data:{reason}}); return true }})}>暂停项目</button>}
        {detail.project.status==='PAUSED' && <button type="button" className="quiet" onClick={()=>void act('/projects/'+detail.project.project_id+'/resume',{method:'POST',data:{}})}>恢复项目</button>}
        {['IN_PROGRESS','PAUSED'].includes(detail.project.status) && <button type="button" className="quiet" onClick={()=>void act('/projects/'+detail.project.project_id+'/complete',{method:'POST',data:{}})}>标记完成</button>}
        {['COMPLETED','PAUSED'].includes(detail.project.status) && <button type="button" className="quiet" onClick={()=>setAction({title:'归档项目',needReason:true,hint:'归档后项目默认只读，成员、历史来源与定稿全部保留；可在需要时恢复。',run: async reason=>{ await act('/projects/'+detail.project.project_id+'/archive',{method:'POST',data:{reason}}); return true }})}>归档项目</button>}
        {detail.project.status==='ARCHIVED' && <button type="button" className="quiet" onClick={()=>void act('/projects/'+detail.project.project_id+'/restore',{method:'POST',data:{}})}>恢复项目</button>}
        {canManage(detail.project.project_id) && <button type="button" className="quiet" onClick={()=>setAction({title:'项目负责人移交',needReason:true,hint:'请输入接任者登录账号；原因必填。旧负责人保留非负责人角色。',run: async value=>{ const [login,...rest]=value.split(/\s+/); if(!login) throw new Error('请输入接任者登录账号'); await act('/projects/'+detail.project.project_id+'/transfer',{method:'POST',data:{new_owner_login:login,keep_old_as_member:true,reason:rest.join(' ')||'负责人移交'}}); return true }})}>移交负责人</button>}
        {canManage(detail.project.project_id) && <button type="button" className="quiet" onClick={()=>setMemberOpen(true)}>添加 / 调整成员</button>}
        <button type="button" className="quiet danger-text" onClick={()=>setErr('删除空项目请由项目负责人在项目工作空间“成员权限 → 项目状态与生命周期”查看实际影响并确认。')}>删除空项目（在项目内操作）</button>
        {detail.project.status!=='DELETED' && (current.projects.some(p=>p.project_id===detail.project.project_id) ? <button type="button" className="quiet" onClick={()=>{ setDetail(null); openProject(detail.project.project_id) }}>进入项目工作空间</button> : <span className="muted">非项目成员：仅可查看管理元数据，不能进入研究工作空间</span>)}
      </div>
      {detail.project.status_reason && <p className="muted">状态说明：{detail.project.status_reason}</p>}
      <h3>项目成员（仅管理元数据）</h3><div className="table-scroll"><table className="admin-table compact"><thead><tr><th>成员</th><th>学院</th><th>项目角色</th></tr></thead><tbody>{detail.members.map((m:any)=><tr key={m.user_id}><td><strong>{m.display_name || m.login}</strong><small>{m.login}</small></td><td>{m.college || '—'}</td><td>{m.capabilities.map(capabilityName).join('、') || '无'}</td></tr>)}</tbody></table></div>
    </div></div>}
    {memberOpen && <Dialog title="添加或调整项目成员" onClose={()=>setMemberOpen(false)}><label className="field"><span>成员登录账号</span><input aria-label="成员登录账号" value={mLogin} onChange={e=>setMLogin(e.target.value)}/></label><div className="cap-checks">{CAPS.filter(c=>c!=='PUBLISH_EXAMPLES').map(c=><label className="check" key={c}><input type="checkbox" checked={mCaps.includes(c)} onChange={e=>setMCaps(v=>e.target.checked?[...v,c]:v.filter(x=>x!==c))}/>{capabilityName(c)}</label>)}</div><p className="muted">成员调整只更新项目成员关系，历史提交、裁定与签发来源不会改写。</p><div className="dialog-actions"><button type="button" className="quiet" onClick={()=>setMemberOpen(false)}>取消</button><button type="button" onClick={()=>void addMember()}>确认成员变更</button></div></Dialog>}
    {action && <ActionDialog title={action.title} needReason={action.needReason} placeholder={action.hint || '请输入'} onClose={()=>setAction(null)} onConfirm={async value=>{ await action.run(value); setAction(null); setRefresh(x=>x+1) }}/>}
  </>
}

function Audit() {
  const [data, setData] = useState<any>(null), [q, setQ] = useState(''), [action, setAction] = useState(''), [err, setErr] = useState('')
  useEffect(() => { const p = new URLSearchParams(); if(q)p.set('q',q); if(action)p.set('action',action); adminApi('/admin/audit?'+p).then(setData).catch(e=>setErr(e.message)) }, [q,action])
  return <><div className="admin-heading"><h1>操作审计</h1><p>管理操作只追加、不允许修改或删除；记录操作者、对象、结果、原因与请求编号，不保存密码、令牌或研究正文。</p></div><div className="toolbar"><input type="search" aria-label="搜索审计记录" placeholder="搜索操作者、动作、对象或原因" value={q} onChange={e=>setQ(e.target.value)}/><input aria-label="按动作筛选" placeholder="动作代码，如 PROJECT_ARCHIVED" value={action} onChange={e=>setAction(e.target.value)}/></div><ErrorLine error={err}/>{!data?<Loading/>:<><div className="table-meta">共 {data.total} 条记录</div><div className="table-scroll"><table className="admin-table"><thead><tr><th>时间</th><th>操作者</th><th>动作</th><th>对象</th><th>结果</th><th>原因</th><th>请求编号</th><th>详情</th></tr></thead><tbody>{data.items.map((a:any)=><tr key={a.id}><td>{fmt(a.occurred_at)}</td><td>{a.actor_login}</td><td><code>{a.action}</code></td><td>{a.object_type}{a.object_id ? ' · ' + a.object_id.slice(0,8) : ''}</td><td>{a.result}</td><td>{a.reason || '—'}</td><td><small>{a.request_id ? a.request_id.slice(0,8) : '—'}</small></td><td><details><summary>查看</summary><pre className="json-detail">{JSON.stringify(a.details)}</pre></details></td></tr>)}</tbody></table></div>{!data.items.length&&<Empty>暂无审计记录。</Empty>}</>}</>
}

function SpecialAccess({ current }: { current: User }) {
  const [requests, setRequests] = useState<any>(null), [projects, setProjects] = useState<any[]>([]), [approvals, setApprovals] = useState<any[]>([]), [err, setErr] = useState(''), [form, setForm] = useState<any>({ project_id:'', scopes:['TEXT'], hours:2, reason:'' }), [content, setContent] = useState<any>(null), [refresh, setRefresh] = useState(0), [reject, setReject] = useState<any>(null)
  useEffect(() => { adminApi('/admin/special-access').then(setRequests).catch(e=>setErr(e.message)); adminApi('/admin/projects?limit=100').then(d=>setProjects(d.items)).catch(()=>{}); adminApi('/access-approvals').then(d=>setApprovals(d.items || [])).catch(()=>{}) }, [refresh])
  async function submit() { try { await adminApi('/admin/special-access', { method:'POST', data:{ project_id:form.project_id, scopes:form.scopes, hours:Number(form.hours), reason:form.reason } }); setForm({ ...form, reason:'' }); setRefresh(x=>x+1); setErr('') } catch (e:any) { setErr(e.message) } }
  async function decide(id: string, approve: boolean, reason = '') { try { await adminApi('/access-approvals/' + id + (approve?'/approve':'/reject'), { method:'POST', data:{ reason } }); setRefresh(x=>x+1); setReject(null) } catch (e:any) { setErr(e.message) } }
  async function view(id: string) { try { setContent(await adminApi('/admin/special-access/' + id + '/content')) } catch (e:any) { setErr(e.message) } }
  return <><div className="admin-heading"><h1>特殊访问</h1><p>系统管理员默认不能读取研究正文、草稿、盲标结果或学生练习。故障排查确需访问时，须说明原因、选择最小范围与期限，并由独立的项目负责人批准；申请人不能自批，缺少合格审批人时不放行，也不会转交其他管理员代替审批；过程全部留痕。</p></div><ErrorLine error={err}/>
    <section className="panel"><h2>提交受限访问申请</h2><div className="form-grid"><label className="field"><span>项目 *</span><select aria-label="特殊访问项目" value={form.project_id} onChange={e=>setForm({...form,project_id:e.target.value})}><option value="">选择项目</option>{projects.map((p:any)=><option key={p.project_id} value={p.project_id}>{p.name}（{projectStatusName(p.status)}）</option>)}</select></label><label className="field"><span>使用期限（小时，1–24）*</span><input type="number" min={1} max={24} value={form.hours} onChange={e=>setForm({...form,hours:e.target.value})}/></label><div className="field full"><span>资源范围 *</span><div className="cap-checks"><label className="check"><input type="checkbox" checked={form.scopes.includes('TEXT')} onChange={e=>setForm({...form,scopes:e.target.checked?[...form.scopes,'TEXT']:form.scopes.filter((x:string)=>x!=='TEXT')})}/>原文（只读）</label><label className="check"><input type="checkbox" checked={form.scopes.includes('FINAL_RESULTS')} onChange={e=>setForm({...form,scopes:e.target.checked?[...form.scopes,'FINAL_RESULTS']:form.scopes.filter((x:string)=>x!=='FINAL_RESULTS')})}/>已定稿成果（只读）</label></div></div><label className="field full"><span>申请原因 *</span><textarea aria-label="特殊访问原因" rows={2} value={form.reason} onChange={e=>setForm({...form,reason:e.target.value})}/></label></div><p className="muted">仅限原文与已定稿成果的只读范围；不包含未提交草稿、独立标注结果、裁定意见、学生练习，也不能提交、裁定或签发。批准前不可查看；到期自动失效；申请人、负责人（原审批人）或超级管理员可提前撤销。</p><div className="dialog-actions"><button type="button" onClick={()=>void submit()}>提交特殊访问申请</button></div></section>
    {approvals.length > 0 && <section className="panel"><h2>待我审批（项目负责人）</h2><ul className="plain-list">{approvals.map((a:any)=><li key={a.id}><strong>{a.project_name} · {a.requester} 申请 {(a.scopes||[]).join('、')}</strong><small>{a.reason} · {fmt(a.created_at)}</small><button type="button" onClick={()=>void decide(a.id,true)}>批准</button><button type="button" className="quiet" onClick={()=>setReject(a)}>拒绝</button></li>)}</ul></section>}
    {!requests ? <Loading/> : <section className="panel"><h2>特殊访问记录</h2><div className="table-scroll"><table className="admin-table"><thead><tr><th>项目</th><th>申请人</th><th>范围</th><th>原因</th><th>状态</th><th>生效 / 到期</th><th>操作</th></tr></thead><tbody>{requests.items.map((a:any)=><tr key={a.id}><td>{a.project_name}</td><td>{a.requester}</td><td>{(a.scopes||[]).join('、')}</td><td className="wrap-cell">{a.reason}</td><td>{({PENDING:'待审批',APPROVED:'已批准',REJECTED:'已拒绝',REVOKED:'已撤销',EXPIRED:'已过期'} as any)[a.status] || a.status}{a.block_reason && <small>{a.block_reason}</small>}</td><td>{fmt(a.starts_at)} — {fmt(a.expires_at)}</td><td>{a.status==='APPROVED' && a.requester===current.login && <button type="button" className="link-button" onClick={()=>void view(a.id)}>只读查看</button>} {(a.status==='APPROVED'||a.status==='PENDING') && <button type="button" className="link-button" onClick={()=>void adminApi('/admin/special-access/'+a.id+'/revoke',{method:'POST',data:{}}).then(()=>setRefresh(x=>x+1)).catch(e=>setErr(e.message))}>撤销</button>}</td></tr>)}</tbody></table></div>{!requests.items.length&&<Empty>暂无特殊访问申请。</Empty>}</section>}
    {content && <Dialog title="特殊访问 · 临时只读" onClose={()=>setContent(null)} wide><div className="access-banner">你正在使用受控特殊访问权限。本次访问已记录，范围与到期时间受限，不提供编辑、提交、签发或批量导出。</div><p>到期时间：{fmt(content.expires_at)} · 范围：{(content.scopes||[]).join('、')}</p>{content.documents && <><h3>原文（只读）</h3>{content.documents.map((d:any)=><details key={d.document_version_id}><summary>{d.title} · 版本 {d.version_no}</summary><pre className="document-readonly">{d.text}</pre></details>)}</>}{content.final_results && <><h3>已定稿成果元数据</h3><ul className="plain-list">{content.final_results.map((r:any)=><li key={r.result_id}><strong>定稿 {r.result_id.slice(0,8)}</strong><small>签发于 {fmt(r.signed_at)} · 命题 {r.graph?.spans?.length || 0} · 关系 {r.graph?.relations?.length || 0}</small></li>)}</ul></>}<div className="dialog-actions"><button type="button" onClick={()=>setContent(null)}>关闭并离开</button></div></Dialog>}
    {reject && <ActionDialog title="拒绝特殊访问" needReason placeholder="填写拒绝原因" onClose={()=>setReject(null)} onConfirm={async v=>{ await decide(reject.id,false,v) }}/>}
  </>
}

function Runtime() {
  const [d, setD] = useState<any>(null), [err, setErr] = useState('')
  useEffect(() => { adminApi('/admin/runtime').then(setD).catch(e=>setErr(e.message)) }, [])
  return <><div className="admin-heading"><h1>运行状态</h1><p>只展示可靠来源的真实运行指标；未接入的项目明确显示不可用。</p></div><ErrorLine error={err}/>{!d?<Loading/>:<><div className="metric-row"><div className="metric"><span>服务状态</span><strong>{d.status === 'UP' ? '正常' : '降级'}</strong></div><div className="metric"><span>数据库连接</span><strong>{d.database ? '正常' : '异常'}</strong></div><div className="metric"><span>系统版本</span><strong>{d.version}</strong></div><div className="metric"><span>最近启动</span><strong className="small-value">{fmt(d.started_at)}</strong></div></div><section className="panel"><h2>资源使用（当前 Java 进程与日志卷）</h2><dl className="detail-list"><div><dt>JVM 已用 / 已分配 / 最大内存</dt><dd>{d.memory.used_mb} / {d.memory.total_mb} / {d.memory.max_mb} MB</dd></div><div><dt>日志卷可用空间</dt><dd>{d.disk.configured ? d.disk.free_mb + ' MB 可用 / 共 ' + d.disk.total_mb + ' MB' : '未配置或路径不可用'}</dd></div><div><dt>维护模式</dt><dd>{d.maintenance ? '已开启（仅管理员可进行维护准备）' : '未开启'}</dd></div><div><dt>最近备份</dt><dd>{d.backup.status}</dd></div></dl></section><p className="table-foot">说明：系统版本为应用内置版本标识；备份状态来自运维脚本写入的已校验标记。未接入的监控指标不会伪装为正常。</p></>}</>
}
function Backups() {
  const [d, setD] = useState<any>(null), [err, setErr] = useState('')
  useEffect(() => { adminApi('/admin/backups').then(setD).catch(e => setErr(e.message)) }, [])
  const statusText: Record<string,string> = { UNCONFIGURED: '尚未配置备份标记', MISSING: '未找到已验证备份（尚未执行备份或标记路径不可用）', UNREADABLE: '备份标记无法读取', VERIFIED: '已通过验证' }
  const mb = (bytes?: number) => typeof bytes === 'number' ? (bytes / 1048576).toFixed(2) + ' MB（' + bytes.toLocaleString('zh-CN') + ' 字节）' : '—'
  return <><div className="admin-heading"><h1>备份管理</h1><p>复用 M6-08 已验证的全量 + WAL + 恢复脚本。管理界面只读展示最新已验证备份，不提供任意命令、路径参数或一键覆盖生产库。</p></div><ErrorLine error={err}/>{!d?<Loading/>:<section className="panel"><h2>最近备份标记</h2>{d.latest?.status==='VERIFIED'?<dl className="detail-list">
    <div><dt>完整性状态</dt><dd>{d.integrity}</dd></div>
    <div><dt>备份时间</dt><dd>{fmt(d.latest.backup_time)}</dd></div>
    <div><dt>最近校验时间</dt><dd>{fmt(d.latest.verified_at)}（{d.latest.age_minutes} 分钟前）</dd></div>
    <div><dt>最近结果</dt><dd>已发布校验标记；恢复点 {d.latest.restore_point || '—'}</dd></div>
    <div><dt>备份大小</dt><dd>{mb(d.latest.size_bytes)}<small>全量 {mb(d.latest.base_bytes)}；WAL {mb(d.latest.wal_bytes)} · {d.latest.wal_segments} 段</small></dd></div>
    <div><dt>全量清单 SHA-256</dt><dd><code>{d.latest.manifest_sha256 || '—'}</code></dd></div>
  </dl>:<p className="muted">当前状态：{statusText[d.latest?.status || 'UNCONFIGURED'] || d.latest?.status}。尚未配置或尚未执行可验证备份时，本页不显示虚假历史与大小。</p>}
  <h3>恢复演练结果</h3><p className="muted">{d.restore_drill ? d.restore_drill : d.restore_drill_note}</p>
  <p className="muted">{d.note}</p>
  <h3>恢复演练指引</h3><ol className="plain-steps"><li>在隔离测试环境运行 <code>scripts/reliability.ps1 -IncludeRestore</code> 或 <code>apps/web/ops/check-restore.mjs</code>。</li><li>在独立目录/端口核验数据表、文件哈希和定稿来源一致。</li><li>正式环境恢复必须由运行负责人审批、隔离验证并安排切换与回退，不在本界面一键覆盖。</li></ol></section>}</>
}function Settings({ user }: { user: User }) {
  const [data, setData] = useState<any>(null), [err, setErr] = useState(''), [saved, setSaved] = useState(false), [busy, setBusy] = useState(false)
  const superAdmin = user.system_role === 'SUPER_ADMIN'
  useEffect(() => { adminApi('/admin/settings').then(setData).catch(e=>setErr(e.message)) }, [])
  if (err && !data) return <ErrorLine error={err}/>; if (!data) return <Loading/>
  const set = (k: string, v: any) => setData((d: any) => ({ ...d, [k]: v }))
  async function save() { setBusy(true); try { setData(await adminApi('/admin/settings', { method:'PUT', data })); setSaved(true); setErr(''); setTimeout(()=>setSaved(false),1800) } catch (e:any) { setErr(e.message) } finally { setBusy(false) } }
  return <><div className="admin-heading"><h1>系统设置</h1><p>系统名称、机构、登录公告、注册/邀请开关与维护模式都会真实影响登录页、公开入口或业务接口；敏感数据库密码、私钥和云密钥不在此处保存。</p></div>{!superAdmin && <p className="muted">只有超级管理员可以修改系统设置；当前身份可查看。</p>}<ErrorLine error={err}/><section className="panel settings-form"><div className="form-grid"><label className="field"><span>系统显示名称</span><input value={data.system_name || ''} disabled={!superAdmin} onChange={e=>set('system_name',e.target.value)}/></label><label className="field"><span>所属机构</span><input value={data.institution || ''} disabled={!superAdmin} onChange={e=>set('institution',e.target.value)}/></label><label className="field full"><span>登录页公告</span><textarea rows={2} value={data.login_notice || ''} disabled={!superAdmin} onChange={e=>set('login_notice',e.target.value)}/></label><label className="field"><span>默认邀请有效期（小时，1–720）</span><input type="number" min={1} max={720} value={data.default_invite_hours} disabled={!superAdmin} onChange={e=>set('default_invite_hours',Number(e.target.value))}/></label><label className="check"><input type="checkbox" checked={data.registration_enabled} disabled={!superAdmin} onChange={e=>set('registration_enabled',e.target.checked)}/>开放用户自主注册申请（仍需管理员审核）</label><label className="check"><input type="checkbox" checked={data.invitation_enabled} disabled={!superAdmin} onChange={e=>set('invitation_enabled',e.target.checked)}/>允许项目邀请加入</label><label className="check"><input type="checkbox" checked={data.maintenance} disabled={!superAdmin} onChange={e=>set('maintenance',e.target.checked)}/>维护模式（开启后普通账号无法访问业务数据；管理员仍可登录并关闭维护）</label></div><div className="dialog-actions"><button type="button" disabled={!superAdmin || busy} onClick={()=>void save()}>{busy ? '保存中…' : '保存系统设置'}</button>{saved && <span role="status">已保存</span>}</div></section><p className="table-foot">系统版本：M6-09 · 上传大小限制沿用原服务安全配置（PDF/DOCX 10 MiB、TXT 2 MiB、批量/归档限制在对应上传入口提示）。图形 Logo 与配色保持 M6-07 已确认方向。</p></>
}
