import { useEffect, useRef, useState } from 'react'
import type { User } from '../src/session'
import { Library } from '../src/Documents'
import { Dialog, adminApi, capabilityName } from './AdminCenter'

// M6-09B 五步项目创建向导（个人工作空间版）：
// 第一步“下一步”即创建 DRAFT 项目，之后每一步都写入服务器；关闭/刷新后可通过 /projects/drafts 继续。
// 启动前只开放负责人所需的准备操作（基本信息、固定规范、成员、文书冻结）；正式标注与提交仍由服务端拒绝。

type DraftItem = { project_id: string; name: string; code: string; project_type?: string; created_at?: string }
type Member = { user_id: string; login: string; display_name?: string; college?: string; capabilities: string[] }
type Setup = {
  project: {
    project_id: string; name: string; code: string; description: string; project_type: string; college: string; team: string
    expected_end: string; status: string; owner_id: string | null; owner_login: string | null; owner_name: string | null
  }
  members: Member[]
  guide: { guide_version_id?: string; version?: string; rules_sha256?: string; rules?: { content?: string }; published_at?: string }
  documents: { document_id: string; document_version_id: string; version_no: number; title: string }[]
  blockers: string[]
  counts: Record<string, number>
}
type Candidate = { user_id: string; login: string; display_name?: string; college?: string }
type Form = { name: string; code: string; description: string; project_type: string; college: string; team: string; expected_end: string }

const STEPS = ['基本信息', '研究规范', '成员配置', '文书准备', '确认启动']
const CAP_CHOICES = ['MANAGE_WORK', 'ANNOTATE', 'LEAD_REVIEW', 'EXPORT', 'TEACH']

function stepKey(projectId: string) { return 'las.setup.step.' + projectId }
function readStep(projectId: string): number {
  try { return Number(localStorage.getItem(stepKey(projectId)) || '0') } catch { return 0 }
}
function writeStep(projectId: string, step: number) {
  try { localStorage.setItem(stepKey(projectId), String(step)) } catch { /* 隐私模式仅丢失步骤记忆，不影响服务器草稿 */ }
}

function freshForm(user: User): Form {
  return { name: '', code: '', description: '', project_type: 'RESEARCH', college: user.college || '', team: user.team || '', expected_end: '' }
}

function formFromSetup(setup: Setup): Form {
  const p = setup.project
  return { name: p.name || '', code: p.code || '', description: p.description || '', project_type: p.project_type || 'RESEARCH', college: p.college || '', team: p.team || '', expected_end: p.expected_end || '' }
}

export function ProjectSetupWizard({ user, onClose, onDone }: { user: User; onClose: () => void; onDone: (projectId: string) => void }) {
  const [phase, setPhase] = useState<'loading' | 'choose' | 'form'>('loading')
  const [drafts, setDrafts] = useState<DraftItem[]>([])
  const [projectId, setProjectId] = useState<string | null>(null)
  const [step, setStep] = useState(0)
  const [form, setForm] = useState<Form>(() => freshForm(user))
  const [setup, setSetup] = useState<Setup | null>(null)
  const [err, setErr] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    adminApi<{ items: DraftItem[] }>('/projects/drafts')
      .then(data => { if (!active) return; setDrafts(data.items || []); setPhase('choose') })
      .catch((e: any) => { if (!active) return; setErr(e.message || '读取筹备项目失败'); setPhase('choose') })
    return () => { active = false }
  }, [])

  async function refreshSetup(id: string): Promise<Setup | null> {
    try { const next = await adminApi<Setup>('/projects/' + id + '/setup'); setSetup(next); return next }
    catch (e: any) { setErr(e.message || '读取项目筹备信息失败'); return null }
  }

  async function resume(d: DraftItem) {
    setBusy(true); setErr(''); setNotice('')
    try {
      const next = await adminApi<Setup>('/projects/' + d.project_id + '/setup')
      setSetup(next); setProjectId(d.project_id); setForm(formFromSetup(next))
      const saved = readStep(d.project_id)
      setStep(saved >= 1 && saved <= 4 ? saved : next.members.length > 1 ? 2 : 1)
      setPhase('form')
    } catch (e: any) { setErr(e.message || '恢复筹备项目失败') } finally { setBusy(false) }
  }

  function startFresh() {
    setProjectId(null); setSetup(null); setForm(freshForm(user)); setStep(0); setErr(''); setNotice(''); setPhase('form')
  }

  function goStep(next: number) {
    setStep(next); setNotice('')
    if (projectId && next >= 1 && next <= 4) writeStep(projectId, next)
  }

  async function saveBasic() {
    if (!form.name.trim()) { setErr('请填写项目名称。'); return }
    setBusy(true); setErr(''); setNotice('')
    try {
      const payload = { name: form.name.trim(), description: form.description.trim(), college: form.college.trim(), team: form.team.trim(), expected_end: form.expected_end || '' }
      if (!projectId) {
        const created = await adminApi<{ project_id: string }>('/projects', { method: 'POST', data: { ...payload, project_type: form.project_type, ...(form.code.trim() ? { code: form.code.trim().toUpperCase() } : {}) } })
        setProjectId(created.project_id); writeStep(created.project_id, 1)
        await refreshSetup(created.project_id)
        setStep(1); setNotice('已创建筹备项目。之后的步骤会保存到同一项目，不会重复创建。')
      } else {
        await adminApi('/projects/' + projectId, { method: 'PUT', data: payload })
        await refreshSetup(projectId)
        writeStep(projectId, 1); setStep(1); setNotice('基本信息已保存。')
      }
    } catch (e: any) { setErr(e.message || '保存基本信息失败') } finally { setBusy(false) }
  }

  async function fromDocsToConfirm() {
    if (!projectId) return
    setBusy(true); setErr('')
    try {
      const next = await refreshSetup(projectId)
      if (next && next.documents.length === 0) setNotice('尚未导入文书：可以先启动，启动后在工作空间“文书导入”中继续导入。')
      goStep(4)
    } finally { setBusy(false) }
  }

  async function startProject() {
    if (!projectId || busy) return
    setBusy(true); setErr('')
    try {
      await adminApi('/projects/' + projectId + '/start', { method: 'POST', data: {} })
      try { localStorage.removeItem(stepKey(projectId)) } catch { /* ignore */ }
      onDone(projectId)
    } catch (e: any) { setErr(e.message || '启动项目失败'); setBusy(false) }
  }

  function close() { if (!busy) onClose() }

  return <Dialog title="创建研究项目" onClose={close} wide>
    {err && <div className="form-error" role="alert">{err}</div>}
    {notice && <div className="admin-notice" role="status">{notice}</div>}
    {phase === 'loading' && <div className="admin-loading" role="status">正在读取筹备项目…</div>}
    {phase === 'choose' && <DraftChooser drafts={drafts} busy={busy} onResume={d => void resume(d)} onFresh={startFresh} onClose={close}/>}
    {phase === 'form' && <>
      <WizardSteps step={step} projectId={projectId} projectName={setup?.project.name}/>
      {step === 0 && <BasicStep user={user} form={form} setForm={setForm} existing={Boolean(projectId)} busy={busy}/>}
      {step === 1 && <GuideStep setup={setup}/>}
      {step === 2 && projectId && <MemberStep projectId={projectId} setup={setup} refresh={() => refreshSetup(projectId)} setErr={setErr}/>}
      {step === 3 && projectId && <div className="wizard-docs">
        <h3>文书准备</h3>
        <p className="muted">在此复用正式文书导入：选择 TXT / PDF / DOCX 或粘贴正文 → 预览预检 → 核对说理范围 → 冻结为文书版本。也可先跳过，启动后再导入。筹备阶段不会开放标注、提交流程或任务分派。</p>
        <Library id={projectId} created={() => {}} preparation/>
        <p className="muted">文书是否导入不影响启动；尚未导入时，最终确认页和工作空间空状态都会给出下一步指引。</p>
      </div>}
      {step === 4 && <ConfirmStep setup={setup} projectId={projectId}/>}
      <div className="dialog-actions">
        <button type="button" className="quiet" onClick={close} disabled={busy}>稍后继续（保存并关闭）</button>
        {step > 0 && <button type="button" className="quiet" onClick={() => goStep(step - 1)} disabled={busy}>上一步</button>}
        {step === 0 && <button type="button" onClick={() => void saveBasic()} disabled={busy}>{busy ? '保存中…' : projectId ? '保存并下一步' : '创建筹备项目并下一步'}</button>}
        {step === 1 && <button type="button" onClick={() => goStep(2)} disabled={busy}>下一步：成员配置</button>}
        {step === 2 && <button type="button" onClick={() => goStep(3)} disabled={busy}>下一步：文书准备</button>}
        {step === 3 && <button type="button" onClick={() => void fromDocsToConfirm()} disabled={busy}>{busy ? '正在核对…' : '下一步：确认启动'}</button>}
        {step === 4 && <button type="button" onClick={() => void startProject()} disabled={busy || !setup || setup.blockers.length > 0}>{busy ? '正在启动…' : '确认启动项目'}</button>}
      </div>
    </>}
  </Dialog>
}

function DraftChooser({ drafts, busy, onResume, onFresh, onClose }: { drafts: DraftItem[]; busy: boolean; onResume: (d: DraftItem) => void; onFresh: () => void; onClose: () => void }) {
  if (!drafts.length) return <>
    <p>五步完成项目筹备：基本信息 → 研究规范 → 成员配置 → 文书准备 → 确认启动。每一步都会保存到服务器，关闭或刷新后可继续配置；启动前不会开放正式标注与提交。</p>
    <div className="dialog-actions"><button type="button" className="quiet" onClick={onClose}>取消</button><button type="button" onClick={onFresh}>开始配置</button></div>
  </>
  return <>
    <p>检测到未完成的筹备项目。继续配置会恢复到同一个项目，不会重复创建：</p>
    <ul className="plain-list wizard-drafts">{drafts.map(d => <li key={d.project_id}>
      <div><strong>{d.name}</strong><small>{d.code} · 筹备中{d.project_type === 'TEACHING' ? ' · 教学项目' : ''}</small></div>
      <button type="button" disabled={busy} onClick={() => onResume(d)}>继续配置</button>
    </li>)}</ul>
    <div className="dialog-actions"><button type="button" className="quiet" onClick={onClose} disabled={busy}>关闭</button><button type="button" className="quiet" onClick={onFresh} disabled={busy}>新建另一个项目</button><button type="button" onClick={() => { const first = drafts[0]; if (first) onResume(first) }} disabled={busy}>继续最近一次配置</button></div>
  </>
}

function WizardSteps({ step, projectId, projectName }: { step: number; projectId: string | null; projectName?: string }) {
  return <>
    {projectId && <p className="table-foot" role="status">筹备项目：{projectName || '已保存的筹备项目'} · 每一步都会写入服务器，可随时关闭后继续。</p>}
    <div className="wizard-steps" role="list">{STEPS.map((name, index) => <div key={name} role="listitem" className={index === step ? 'current' : index < step ? 'done' : ''}><span>{index + 1}</span>{name}</div>)}</div>
  </>
}

function BasicStep({ user, form, setForm, existing, busy }: { user: User; form: Form; setForm: (next: Form) => void; existing: boolean; busy: boolean }) {
  const set = (key: keyof Form, value: string) => setForm({ ...form, [key]: value })
  return <div className="form-grid">
    <label className="field"><span>项目名称 *</span><input aria-label="项目名称" value={form.name} onChange={e => set('name', e.target.value)} maxLength={120} disabled={busy} required/></label>
    <label className="field"><span>项目编号（留空自动生成）</span><input aria-label="项目编号" value={form.code} onChange={e => set('code', e.target.value.toUpperCase())} maxLength={32} disabled={busy || existing} placeholder="3–32 位大写字母、数字、连字符或下划线"/></label>
    <label className="field"><span>项目类型</span><select aria-label="项目类型" value={form.project_type} onChange={e => set('project_type', e.target.value)} disabled={busy || existing}><option value="RESEARCH">研究项目</option><option value="TEACHING">教学项目</option></select></label>
    <label className="field"><span>项目负责人</span><input aria-label="项目负责人" value={(user.display_name || user.login) + '（' + user.login + '）'} readOnly disabled/></label>
    <label className="field"><span>所属学院</span><input aria-label="所属学院" value={form.college} onChange={e => set('college', e.target.value)} maxLength={200} disabled={busy}/></label>
    <label className="field"><span>课题组 / 研究团队</span><input aria-label="课题组" value={form.team} onChange={e => set('team', e.target.value)} maxLength={200} disabled={busy}/></label>
    <label className="field"><span>预计完成日期（可选）</span><input aria-label="预计完成日期" type="date" value={form.expected_end} onChange={e => set('expected_end', e.target.value)} disabled={busy}/></label>
    <label className="field full"><span>项目说明</span><textarea aria-label="项目说明" rows={2} value={form.description} onChange={e => set('description', e.target.value)} maxLength={2000} disabled={busy}/></label>
    {existing && <p className="muted full">项目编号与类型创建后固定；名称、学院、团队、预计完成日期与说明仍可修改。</p>}
  </div>
}

function GuideStep({ setup }: { setup: Setup | null }) {
  const guide = setup?.guide
  return <div className="rule-preview">
    <h3>标准研究规范 · {guide?.version || 'v1.2'}（固定规则，只读）</h3>
    <p>以下为当前项目实际采用的指南版本与已确认规则；本步骤不提供编辑控件。未经负责人确认的学术规则保持待决，不在向导内改变。</p>
    <ul>
      <li>双人独立切分，提交前互不交流；一致性 = 完全相同区间数 / 较大区间数，<strong>严格超过 80%</strong> 后才由主裁统一切分，恰好 80% 不通过。</li>
      <li>命题：SF、GF、SM、SM-C、GM 及其细分；非命题：IS、AS、SS、JG、JD、Non-O 不参与关系。</li>
      <li>关系：支持 S、反对 A、组合 J、匹配 M、同一 I；禁止非命题进入关系、循环与悬空引用。</li>
      <li>由主裁主动完成分阶段裁定并签发；成果只读、保留完整来源；教学练习与正式研究隔离。</li>
      <li>后续标注：成员按分配任务独立标注 → 提交快照；裁定者依据一致性与争议发起裁定并签发；定稿后不再改写。</li>
    </ul>
    <dl className="detail-list">
      <div><dt>指南版本</dt><dd>{guide?.version || 'v1.2'}（已随项目创建发布）</dd></div>
      <div><dt>规则摘要 SHA-256</dt><dd><code>{guide?.rules_sha256 || '读取中…'}</code></dd></div>
    </dl>
    {guide?.rules?.content && <details><summary>查看指南模板正文</summary><pre className="json-detail">{guide.rules.content}</pre></details>}
  </div>
}

function MemberStep({ projectId, setup, refresh, setErr }: { projectId: string; setup: Setup | null; refresh: () => Promise<Setup | null>; setErr: (msg: string) => void }) {
  const [query, setQuery] = useState('')
  const [candidates, setCandidates] = useState<Candidate[]>([])
  const [caps, setCaps] = useState<string[]>(['ANNOTATE'])
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState(false)
  const latest = useRef(0)
  const members = setup?.members || []
  const login = query.trim().toLowerCase()
  const existing = members.find(m => m.login === login)

  useEffect(() => {
    const q = query.trim()
    const id = ++latest.current
    if (q.length < 1) { setCandidates([]); setSearching(false); return }
    setSearching(true)
    const timer = window.setTimeout(() => {
      adminApi<{ items: Candidate[] }>('/projects/' + projectId + '/member-candidates?q=' + encodeURIComponent(q))
        .then(data => { if (id === latest.current) { setCandidates(data.items || []); setSearching(false) } })
        .catch((e: any) => { if (id === latest.current) { setCandidates([]); setSearching(false); setErr(e.message || '搜索成员失败') } })
    }, 250)
    return () => window.clearTimeout(timer)
  }, [query, projectId, setErr])

  function pick(c: Candidate) {
    setQuery(c.login); setCaps(members.find(m => m.login === c.login)?.capabilities ? [...(members.find(m => m.login === c.login)?.capabilities || [])] : ['ANNOTATE']); setCandidates([])
  }
  function edit(m: Member) { setQuery(m.login); setCaps([...m.capabilities]); setCandidates([]) }
  function toggle(cap: string, on: boolean) { setCaps(v => on ? [...new Set([...v, cap])] : v.filter(x => x !== cap)) }

  async function saveMember() {
    if (!login) { setErr('请先搜索并选择或输入一个已有账号登录名。'); return }
    setBusy(true); setErr('')
    try {
      await adminApi('/projects/' + projectId + '/members', { method: 'PUT', data: { login, previous: existing?.capabilities || [], capabilities: caps } })
      await refresh(); setQuery(''); setCaps(['ANNOTATE']); setCandidates([])
    } catch (e: any) { setErr(e.message || '保存成员失败') } finally { setBusy(false) }
  }
  async function remove(m: Member) {
    if (m.login === setup?.project.owner_login) { setErr('负责人不能在此移除；如需更换负责人，请在项目启动后使用“移交负责人”。'); return }
    setBusy(true); setErr('')
    try { await adminApi('/projects/' + projectId + '/members', { method: 'PUT', data: { login: m.login, previous: m.capabilities, capabilities: [] } }); await refresh(); if (login === m.login) { setQuery(''); setCaps(['ANNOTATE']) } }
    catch (e: any) { setErr(e.message || '移除成员失败') } finally { setBusy(false) }
  }

  const annotators = members.filter(m => m.capabilities.includes('ANNOTATE')).length
  const leads = members.filter(m => m.capabilities.includes('LEAD_REVIEW')).length
  const managers = members.filter(m => m.capabilities.includes('MANAGE_WORK')).length
  return <>
    <p>通过登录名或姓名搜索已有且已激活的账号，为成员分配允许的项目角色。筹备阶段允许暂时缺少部分成员；启动只要求至少一名可用负责人，指南固定为 v1.2。</p>
    <div className="member-summary" role="status">
      <span>可用负责人 <strong>{managers}</strong></span>
      <span>标注员 <strong>{annotators}</strong>{annotators < 2 && <small>（正式双人独立切分建议至少 2 名）</small>}</span>
      <span>裁定者 <strong>{leads}</strong>{leads < 1 && <small>（正式裁定与签发建议至少 1 名）</small>}</span>
    </div>
    <div className="inline-add wizard-member-search">
      <input aria-label="搜索成员账号或姓名" placeholder="搜索已有用户：登录名或姓名" value={query} onChange={e => { setQuery(e.target.value); setCandidates([]) }}/>
      {searching && <small role="status">正在搜索…</small>}
      {candidates.length > 0 && <div className="candidate-list" role="listbox" aria-label="成员搜索结果">{candidates.map(c => <button type="button" role="option" key={c.user_id} aria-selected={login === c.login} onClick={() => pick(c)}>
        <strong>{c.login}</strong><small>{c.display_name || '—'}{c.college ? ' · ' + c.college : ''}{members.some(m => m.login === c.login) ? ' · 已在项目中' : ''}</small>
      </button>)}</div>}
      {query.trim() && !candidates.length && !searching && !existing && <small className="muted">没有匹配的已激活账号；也可直接输入完整登录名后添加。</small>}
    </div>
    <div className="cap-checks" aria-label="项目角色">{CAP_CHOICES.map(c => <label key={c} className="check"><input type="checkbox" checked={caps.includes(c)} onChange={e => toggle(c, e.target.checked)}/>{capabilityName(c)}</label>)}</div>
    <div className="dialog-actions wizard-member-actions">
      {existing && <button type="button" className="quiet" onClick={() => { setQuery(''); setCaps(['ANNOTATE']) }} disabled={busy}>取消编辑</button>}
      <button type="button" onClick={() => void saveMember()} disabled={busy || !login}>{busy ? '保存中…' : existing ? '保存角色调整（' + existing.login + '）' : '添加成员'}</button>
    </div>
    <h3>已选成员（{members.length}）</h3>
    {members.length ? <ul className="plain-list wizard-members">{members.map(m => <li key={m.user_id}>
      <div><strong>{m.login}{m.login === setup?.project.owner_login ? ' · 项目负责人' : ''}</strong><small>{m.display_name || '—'} · {(m.capabilities || []).map(capabilityName).join('、') || '暂无角色'}</small></div>
      <div><button type="button" className="link-button" onClick={() => edit(m)} disabled={busy}>编辑角色</button>{m.login !== setup?.project.owner_login && <button type="button" className="link-button" onClick={() => void remove(m)} disabled={busy}>移除</button>}</div>
    </li>)}</ul> : <div className="admin-empty">暂无其他成员；项目负责人当前只有你一人。</div>}
  </>
}

function ConfirmStep({ setup, projectId }: { setup: Setup | null; projectId: string | null }) {
  if (!setup || !projectId) return <div className="admin-loading" role="status">正在汇总项目筹备信息…</div>
  const p = setup.project
  const guide = setup.guide
  return <div className="confirm-summary">
    <h3>确认创建并启动项目</h3>
    <dl className="detail-list">
      <div><dt>项目名称</dt><dd>{p.name}</dd></div>
      <div><dt>项目编号 / 类型</dt><dd>{p.code} · {p.project_type === 'TEACHING' ? '教学项目' : '研究项目'}</dd></div>
      <div><dt>负责人</dt><dd>{p.owner_name || p.owner_login || '未设置'}（{p.owner_login || '—'}）</dd></div>
      <div><dt>学院 / 团队 / 预计完成</dt><dd>{[p.college, p.team, p.expected_end].filter(Boolean).join(' / ') || '—'}</dd></div>
      <div><dt>研究规范</dt><dd>{guide.version || '未发布'} · 固定规则，不可在本步骤修改{guide.rules_sha256 ? ' · ' + guide.rules_sha256.slice(0, 12) + '…' : ''}</dd></div>
      <div><dt>成员（{setup.members.length}）</dt><dd>{setup.members.map(m => m.login + '：' + (m.capabilities.map(capabilityName).join('、') || '无角色')).join('；') || '仅项目负责人'}</dd></div>
      <div><dt>文书（{setup.documents.length}）</dt><dd>{setup.documents.length ? setup.documents.map(d => d.title + ' · 第 ' + d.version_no + ' 版').join('；') : '尚未导入，启动后可在工作空间继续导入'}</dd></div>
      <div><dt>启动条件</dt><dd>{setup.blockers.length ? <span className="form-error" role="alert">尚未满足：{setup.blockers.join('；')}</span> : '已满足：可用项目负责人、研究指南版本'}</dd></div>
    </dl>
    <p className="muted">启动后的实际影响：项目状态由“筹备中”变为“进行中”，成员可依据项目角色进入研究、裁定与导出流程；尚未导入文书或尚未创建任务时，工作空间显示明确空状态与下一步指引。指南版本、已冻结文书与成员配置保留，之后可暂停、恢复、归档。</p>
    {setup.documents.length === 0 && <p className="muted">下一步指引：启动后进入项目 → “文书导入”导入并冻结文书 → “查看与分派”创建双人独立切分任务。</p>}
  </div>
}
