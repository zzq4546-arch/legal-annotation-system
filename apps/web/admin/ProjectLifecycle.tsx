import { useState } from 'react'
import type { User } from '../src/session'
import { ActionDialog, adminApi, projectStatusName } from './AdminCenter'

// M6-09B 项目负责人工作空间内的生命周期面板：
// 暂停/恢复/完成/归档/恢复归档/移交/空项目软删除全部调用既有受控接口；每次操作后重新读取 /me，
// 项目状态与可进入项目列表保持一致。非负责人（包括非成员的员工）不会获得这些操作能力。

type Project = User['projects'][number]
type Action = { title: string; needReason?: boolean; placeholder?: string; path: string; body?: (value: string) => any; success: string }

const COUNT_LABELS: Record<string, string> = {
  documents: '文书', work_items: '研究任务', tasks: '任务', assignments: '分派', drafts: '草稿', submissions: '提交快照',
  reviews: '裁定轮次', review_decisions: '裁定记录', review_inputs: '裁定输入', review_issues: '裁定事项', expert_events: '专家事件',
  segment_sets: '统一底稿', segmentation_metrics: '切分指标', final_results: '定稿', finalize_requests: '签发请求', guide_acknowledgements: '指南确认',
  classes: '教学班级', examples: '教学样例', practice_attempts: '学生练习', import_batches: '批量导入', archive_jobs: '归档作业',
  file_downloads: '成果下载', historical_samples: '历史来源',
}

function nonZeroEntries(counts: Record<string, number> | undefined) {
  return Object.entries(counts || {}).filter(([, value]) => Number(value) > 0)
}

export function ProjectLifecycle({ project, onReload, onGone }: { project: Project; onReload: () => Promise<User | null>; onGone: () => void }) {
  const id = project.project_id
  const status = project.status || ''
  const [msg, setMsg] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const [action, setAction] = useState<Action | null>(null)
  const [transferOpen, setTransferOpen] = useState(false), [newOwner, setNewOwner] = useState(''), [keepOld, setKeepOld] = useState(true), [transferReason, setTransferReason] = useState('')
  const [impact, setImpact] = useState<any>(null), [impactLoading, setImpactLoading] = useState(false), [confirmName, setConfirmName] = useState(''), [deleteReason, setDeleteReason] = useState('')

  async function exec(target: Action, value: string) {
    setBusy(true); setErr(''); setMsg('')
    try {
      await adminApi('/projects/' + id + '/' + target.path, { method: 'POST', data: target.body ? target.body(value) : {} })
      const next = await onReload()
      if (!next?.projects.some(p => p.project_id === id)) { onGone(); return }
      setMsg(target.success)
    } finally { setBusy(false) }
  }

  async function submitTransfer() {
    if (!newOwner.trim()) { setErr('请输入接任者登录账号。'); return }
    if (!transferReason.trim()) { setErr('请填写移交原因。'); return }
    try {
      await exec({ title: '项目负责人移交', path: 'transfer', success: '负责人已移交。历史提交、裁定与签发的作者和来源不会被改写。', body: () => ({ new_owner_login: newOwner.trim().toLowerCase(), keep_old_as_member: keepOld, reason: transferReason.trim() }) }, '')
      setTransferOpen(false); setNewOwner(''); setTransferReason('')
    } catch (cause: any) { setErr(cause?.message || '负责人移交失败') }
  }

  async function loadImpact() {
    setImpactLoading(true); setErr(''); setMsg('')
    try { setImpact(await adminApi('/projects/' + id + '/delete-impact')); setConfirmName(''); setDeleteReason('') }
    catch (cause: any) { setErr(cause?.message || '读取删除影响失败') } finally { setImpactLoading(false) }
  }

  async function confirmDelete() {
    if (!impact) return
    setBusy(true); setErr('')
    try {
      await adminApi('/projects/' + id + '/delete', { method: 'POST', data: { confirm_name: confirmName.trim(), reason: deleteReason.trim() || '空项目删除' } })
      setImpact(null); onGone()
    } catch (cause: any) { setErr(cause?.message || '删除空项目失败'); setBusy(false) }
  }

  const canTransfer = ['DRAFT', 'IN_PROGRESS', 'PAUSED'].includes(status)
  const busyEntries = nonZeroEntries(impact?.counts)
  return <section className="project-lifecycle" aria-label="项目生命周期管理">
    <div className="line"><h2>项目状态与生命周期</h2><span className={'status-badge ' + status.toLowerCase()}>{projectStatusName(status)}</span></div>
    <p className="muted">由项目负责人执行。暂停不会丢弃已保存内容；归档后项目只读但可按权限查看历史成果；已定稿内容和来源不会因状态变化被改写。</p>
    <div className="detail-actions lifecycle-actions">
      {status === 'DRAFT' && <button type="button" disabled={busy} onClick={() => setAction({ title: '启动项目', path: 'start', success: '项目已启动，进入进行中。' })}>启动项目</button>}
      {status === 'IN_PROGRESS' && <button type="button" className="quiet" disabled={busy} onClick={() => setAction({ title: '暂停项目', needReason: true, placeholder: '暂停原因（例如：材料核对中）', path: 'pause', body: v => ({ reason: v }), success: '项目已暂停：新的保存与提交会被拒绝，已保存内容与草稿保留。' })}>暂停项目</button>}
      {status === 'PAUSED' && <button type="button" className="quiet" disabled={busy} onClick={() => setAction({ title: '恢复项目', path: 'resume', success: '项目已恢复，可继续原有工作。' })}>恢复项目</button>}
      {['IN_PROGRESS', 'PAUSED'].includes(status) && <button type="button" className="quiet" disabled={busy} onClick={() => setAction({ title: '标记项目完成', path: 'complete', success: '项目已标记完成，可继续归档。' })}>标记完成</button>}
      {['PAUSED', 'COMPLETED'].includes(status) && <button type="button" className="quiet" disabled={busy} onClick={() => setAction({ title: '归档项目', needReason: true, placeholder: '归档原因', path: 'archive', body: v => ({ reason: v }), success: '项目已归档为只读，历史成果与来源保留，可随时恢复归档。' })}>归档项目</button>}
      {status === 'ARCHIVED' && <button type="button" className="quiet" disabled={busy} onClick={() => setAction({ title: '从归档恢复', path: 'restore', success: '项目已恢复到进行中，原定稿与历史来源保持不变。' })}>恢复归档</button>}
      {canTransfer && <button type="button" className="quiet" disabled={busy} onClick={() => { setTransferOpen(v => !v); setErr(''); setMsg('') }}>移交负责人</button>}
      <button type="button" className="quiet" disabled={busy || impactLoading} onClick={() => void loadImpact()}>{impactLoading ? '正在核对…' : '删除空项目'}</button>
    </div>
    {err && <div className="form-error" role="alert">{err}</div>}
    {msg && <div role="status">{msg}</div>}
    {action && <ActionDialog title={action.title} needReason={action.needReason} placeholder={action.placeholder} onClose={() => setAction(null)}
      onConfirm={async value => { await exec(action, value); setAction(null) }}/>}
    {transferOpen && <div className="admin-subpanel" role="group" aria-label="项目负责人移交">
      <h3>移交负责人</h3>
      <p className="muted">接任者必须是已激活的可用账号；移交只改变今后的负责人与管理角色，不修改历史研究作者。</p>
      <label className="field"><span>接任者登录账号 *</span><input aria-label="接任者登录账号" value={newOwner} onChange={e => setNewOwner(e.target.value)} placeholder="已有账号登录名"/></label>
      <label className="check"><input type="checkbox" checked={keepOld} onChange={e => setKeepOld(e.target.checked)}/>原负责人保留为非负责人项目成员</label>
      <label className="field"><span>移交原因 *</span><textarea aria-label="移交原因" rows={2} value={transferReason} onChange={e => setTransferReason(e.target.value)}/></label>
      <div className="dialog-actions"><button type="button" className="quiet" onClick={() => setTransferOpen(false)} disabled={busy}>取消</button><button type="button" onClick={() => void submitTransfer()} disabled={busy}>{busy ? '移交中…' : '确认移交负责人'}</button></div>
    </div>}
    {impact && <div className="admin-subpanel" role="group" aria-label="删除空项目确认">
      <h3>删除空项目：{impact.project.name}</h3>
      <p>服务端正在按以下范围核对（当前状态：{projectStatusName(impact.project.status)}）。只有全部为 0 才允许软删除；任何文书、任务、草稿、提交、裁定、定稿、教学、导入或归档业务数据存在时都会被拒绝，请改用归档。</p>
      {impact.empty ? <p role="status">核对结果：未发现任何文书、任务、草稿、提交、裁定、定稿、教学或导入归档记录。</p> : <div className="form-error" role="alert">核对结果：项目仍有业务数据，不能删除：{busyEntries.map(([key, value]) => (COUNT_LABELS[key] || key) + ' ' + value).join('、')}</div>}
      <details><summary>查看全部检查项</summary><ul className="plain-list compact-counts">{Object.keys(COUNT_LABELS).map(key => <li key={key}>{COUNT_LABELS[key]}：{impact.counts?.[key] ?? 0}</li>)}</ul></details>
      <p className="muted">影响：项目从所有成员的个人工作空间与列表隐藏，旧链接和项目邀请立即失效；记录保留为 DELETED（不物理清除），管理审计保留。删除后不能在本界面恢复。</p>
      <label className="field"><span>输入完整项目名称确认：{impact.project.name}</span><input aria-label="确认删除的项目名称" value={confirmName} onChange={e => setConfirmName(e.target.value)} disabled={!impact.empty}/></label>
      <label className="field"><span>删除原因</span><input aria-label="删除空项目原因" value={deleteReason} onChange={e => setDeleteReason(e.target.value)} placeholder="例如：误建的空项目"/></label>
      <div className="dialog-actions"><button type="button" className="quiet" onClick={() => setImpact(null)} disabled={busy}>取消</button><button type="button" onClick={() => void confirmDelete()} disabled={busy || !impact.empty || confirmName.trim() !== impact.project.name}>{busy ? '删除中…' : '确认软删除空项目'}</button></div>
    </div>}
  </section>
}
