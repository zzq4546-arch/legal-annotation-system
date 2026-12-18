import { useEffect, useState } from 'react'
import { api, message } from '../src/projectApi'
import { Icon } from '../src/Studio'
import { CAPS, capabilityName } from './AdminCenter'

type Invite = { id: string; capabilities: string[]; expires_at: string; max_uses: number; used_count: number; revoked_at: string | null; created_at: string; creator: string; status: 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'EXHAUSTED' }
type Invitation = { id: string; token: string; invite_path: string }

function CreatedInvite({ invite, close }: { invite: Invitation; close: () => void }) {
  const [feedback, setFeedback] = useState('')
  const url = location.origin + invite.invite_path
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value)
      setFeedback(label + '已复制')
    } catch {
      setFeedback('请手动复制上方链接，收件人也可直接粘贴完整链接。')
    }
  }
  return <div className="invite-created">
    <strong>邀请已生成（链接只显示一次）</strong>
    <code>{url}</code>
    <div className="actions">
      <button type="button" className="quiet" onClick={() => copy(url, '链接')}>复制链接</button>
      <button type="button" className="quiet" onClick={() => copy(invite.token, '邀请码')}>复制邀请码</button>
      <button type="button" className="quiet" onClick={close}>关闭</button>
    </div>
    <small role="status">{feedback || '请在登录页或个人工作空间选择“使用邀请码”。'}</small>
  </div>
}

export function InvitesPanel({ project, capabilities }: { project: string; capabilities: string[] }) {
  const allowed = CAPS.filter(role => capabilities.includes(role))
  const [items, setItems] = useState<Invite[]>([]), [caps, setCaps] = useState<string[]>(allowed.includes('ANNOTATE') ? ['ANNOTATE'] : []), [hours, setHours] = useState(72), [maxUses, setMaxUses] = useState(1)
  const [created, setCreated] = useState<Invitation | null>(null), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0)
  useEffect(() => { api<{ items: Invite[] }>(project, '/invites').then(d => setItems(d.items || [])).catch(e => setErr(message(e))) }, [project, refresh])
  async function create() { if (!caps.length) { setErr('请至少选择一个角色。'); return } setBusy(true); setErr(''); try { const r = await api<Invitation>(project, '/invites', { method:'POST', data:{ capabilities:caps, expires_hours:hours, max_uses:maxUses } }); setCreated(r); setRefresh(x=>x+1) } catch (e) { setErr(message(e)) } finally { setBusy(false) } }
  async function revoke(id: string) { try { await api(project, '/invites/' + id, { method:'DELETE' }); if (created?.id === id) setCreated(null); setRefresh(x=>x+1) } catch (e) { setErr(message(e)) } }
  return <section className="invite-panel"><header><div><h2>项目邀请</h2><p>只能邀请他人担任你已有的项目角色。请先选择角色，再生成邀请。</p></div></header>
    {err && <div className="form-error" role="alert">{err}</div>}
    {!allowed.includes('ANNOTATE') && <p>你的账号没有标注员角色。邀请标注员需由同时具备标注权限的负责人操作。</p>}
    <div className="invite-create"><div className="cap-checks">{allowed.map(c => <label key={c} className="check"><input type="checkbox" checked={caps.includes(c)} onChange={e => setCaps(v => e.target.checked ? [...v,c] : v.filter(x=>x!==c))}/>{capabilityName(c)}</label>)}</div>
      <label>有效小时<input aria-label="邀请有效小时" type="number" min={1} max={720} value={hours} onChange={e=>setHours(Number(e.target.value))}/></label>
      <label>可用次数<input aria-label="邀请可用次数" type="number" min={1} max={1000} value={maxUses} onChange={e=>setMaxUses(Number(e.target.value))}/></label>
      <button type="button" onClick={()=>void create()} disabled={busy || !caps.length}>{busy ? '生成中…' : '生成邀请链接'}</button></div>
    {created && <CreatedInvite key={created.id} invite={created} close={() => setCreated(null)}/>}
    {items.length ? <div className="table-scroll"><table className="admin-table compact"><thead><tr><th>创建时间</th><th>角色</th><th>使用</th><th>有效期至</th><th>状态</th><th>操作</th></tr></thead><tbody>{items.map(i => <tr key={i.id}><td>{new Date(i.created_at).toLocaleString('zh-CN')}</td><td>{i.capabilities.map(capabilityName).join('、')}</td><td>{i.used_count} / {i.max_uses}</td><td>{new Date(i.expires_at).toLocaleString('zh-CN')}</td><td>{({ACTIVE:'有效',EXPIRED:'已过期',REVOKED:'已撤销',EXHAUSTED:'已用完'})[i.status] || i.status}</td><td>{i.status === 'ACTIVE' && <button type="button" className="link-button" onClick={()=>void revoke(i.id)}>撤销</button>}</td></tr>)}</tbody></table></div> : <p className="muted">尚未生成邀请。</p>}
  </section>
}
