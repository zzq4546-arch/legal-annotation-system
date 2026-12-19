import { useEffect, useState } from 'react'
import type { User } from '../src/session'
import { request } from '../src/session'
import { ActionDialog, adminApi } from './AdminCenter'

export function HomeExtras({ user }: { user: User }) {
  const [requests, setRequests] = useState<any[]>([]), [approvals, setApprovals] = useState<any[]>([]), [reason, setReason] = useState(''), [msg, setMsg] = useState(''), [busy, setBusy] = useState(false), [maintenance, setMaintenance] = useState(false), [rejecting, setRejecting] = useState<any>(null)
  async function load() {
    try { const pub = await request('/public/config'); if (pub.ok) setMaintenance(Boolean((await pub.json()).maintenance)) } catch {}
    if (!user.can_create_projects) { try { const r = await request('/me/project-creator-requests'); if (r.ok) setRequests(await r.json()) } catch {} }
    try { const a = await adminApi('/access-approvals'); setApprovals(a.items || []) } catch {}
  }
  useEffect(() => { void load() }, [user.user_id])
  async function apply() { if (!reason.trim()) { setMsg('请填写申请原因。'); return } setBusy(true); try { await adminApi('/me/project-creator-requests', { method:'POST', data:{ reason } }); setReason(''); setMsg('申请已提交，请等待管理员审核。'); await load() } catch (e:any) { setMsg(e.message) } finally { setBusy(false) } }
  async function decide(id: string, ok: boolean, why?: string) { try { await adminApi('/access-approvals/' + id + (ok?'/approve':'/reject'), { method:'POST', data:{ reason: why || (ok ? '项目负责人已批准' : '项目负责人拒绝') } }); await load() } catch (e:any) { setMsg(e.message); throw e } }
  const pending = requests.find((r:any) => r.status === 'PENDING')
  return <>
    {maintenance && <section className="home-banner quiet-banner" role="status"><div><strong>系统维护中</strong><span>普通账号暂时无法访问项目数据；管理员仍可登录并关闭维护模式。</span></div></section>}
    {msg && user.can_create_projects && <div className="form-error" role="alert">{msg}</div>}
    {user.can_create_projects && <p>你可以独立创建研究项目</p>}
    {!user.can_create_projects && <CreatorRequest compact={user.classes.length>0}>
      <section className="home-banner quiet-banner">
        <div><strong>需要创建独立研究项目？</strong>
          <span>{pending ? '项目创建权限申请正在审核中。' : '填写用途后由系统管理员审核，通过后即可独立创建。'}</span>
        </div>
        {!pending && <div className="inline-apply">
          <input aria-label="申请项目创建权限原因" placeholder="例如：拟开展合同纠纷论证研究" value={reason} onChange={e=>setReason(e.target.value)}/>
          <button type="button" className="quiet" disabled={busy} onClick={()=>void apply()}>申请项目创建权限</button>
        </div>}
        {msg && <span role="status">{msg}</span>}
      </section>
    </CreatorRequest>}
    {approvals.length > 0 && <section className="home-banner approval-banner"><div><strong>待你审批的特殊访问申请</strong><span>系统管理员申请查看你负责项目中的受限只读资源。仅由项目负责人独立审批，申请人不能自批。</span></div><ul className="plain-list">{approvals.map((a:any)=><li key={a.id}><strong>{a.project_name} · {a.requester}</strong><small>{a.reason} · {(a.scopes||[]).join('、')}</small><button type="button" onClick={()=>void decide(a.id,true).catch(()=>{})}>批准</button><button type="button" className="quiet" onClick={()=>{ setMsg(''); setRejecting(a) }}>拒绝</button></li>)}</ul></section>}
    {rejecting && <ActionDialog title="拒绝特殊访问" needReason placeholder="填写拒绝原因" onClose={()=>setRejecting(null)} onConfirm={async value => { await decide(rejecting.id,false,value); setRejecting(null) }}/>}
  </>
}

function CreatorRequest({compact,children}:{compact:boolean;children:React.ReactNode}) {
  if (!compact) return children
  return <details><summary>申请开展研究项目</summary>{children}</details>
}
