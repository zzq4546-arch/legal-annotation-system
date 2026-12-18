import { useEffect, useState } from 'react'
import { api, ApiError, message } from './projectApi'
import type { Material } from './reviewApi'

type Result = {
  result_id: string; review_revision: number; signed_at: string; signed_by: string
}

type Props = {
  project: string; source: Material; refresh: () => void; active: boolean; sign: (active: boolean) => void
}

export function Signature(props: Props) {
  const { review } = props.source
  if (review.diagram_checked_revision !== review.revision) return null
  if (!props.active) return <button onClick={() => props.sign(true)}>签发定稿</button>
  return <Confirmation {...props} />
}

function Confirmation({ source, project, refresh, sign }: Props) {
  // 同一个确认框内保留原键、版本和输入，响应丢失时可安全重发。
  const [key] = useState(() => crypto.randomUUID())
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const [retry, repeat] = useState(false)
  const { review, tag } = source
  async function submit() {
    lock(true)
    warn('')
    try {
      await api<Result>(project,'/reviews/' + review.review_id + '/finalize',{
        method:'POST',key,headers:{ 'If-Match':tag },data:{ input_sha256:review.input_sha256 },
      })
      refresh()
    } catch (cause) {
      const unknown = !(cause instanceof ApiError) || cause.status >= 500
      repeat(unknown)
      warn(unknown ? '签发结果待确认，请用原请求核对。' : message(cause))
      lock(false)
    }
  }
  return <fieldset className="ledger" disabled={busy}>
    <legend>签发定稿</legend>
    <strong>{review.document.title} · 审查第 {review.revision} 版</strong>
    <small>轮次 {review.work_item_id}</small>
    <p>签发后图示、裁定结论和来源将冻结，本轮无法继续编辑或退回。</p>
    <div className="actions">
      <button onClick={submit}>{retry ? '核对签发结果' : '确认签发'}</button>
      <button className="quiet" onClick={() => sign(false)}>取消</button>
    </div>
    {error && <small role="alert">{error}</small>}
  </fieldset>
}

export function ResultNotice({ project,id }: { project: string; id: string }) {
  const [result, show] = useState<Result>()
  const [error, warn] = useState('')
  useEffect(() => {
    const control = new AbortController()
    api<Result>(project,'/results/'+id,{signal:control.signal})
      .then(data => { if (!control.signal.aborted) show(data) })
      .catch(cause => { if (!control.signal.aborted) warn(message(cause)) })
    return () => control.abort()
  }, [project,id])
  if (!result) return <small>{error || '正在核对定稿…'}</small>
  return <details className="sources">
    <summary>签发信息</summary>
    <small>定稿编号 {result.result_id}</small>
    <small>审查第 {result.review_revision} 版 · {new Date(result.signed_at).toLocaleString()}</small>
    <small>签发人 {result.signed_by}</small>
  </details>
}
