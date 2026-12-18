import { useState } from 'react'
import { useAction, api } from './projectApi'
import { SegmentEditor } from './SegmentEditor'
import { omissions } from './segments'
import { stageName, type Material } from './reviewApi'

type Props = { source: Material; project: string; refresh: () => void }
type Decision = { send: (name: string, data: object) => void; busy: boolean }

function decisionReason(name: string, reason: string) {
  if (name === 'complete-trial') return { feedback:reason }
  return name === 'approve-labels' ? {} : { reason }
}

function allowAlignment(review: Material['review']) {
  return review.status === 'OPEN' && review.phase === 'SEGMENTING' &&
    (!!review.trial_reason || review.segmentation_metric?.passes)
}

export function ReviewDecisions({ source, project, refresh }: Props) {
  const { review, tag } = source
  const action = useAction()
  const [mode, change] = useState('')
  const [reason, setReason] = useState('')
  const canAlign = allowAlignment(review)

  function send(name: string, data: object) {
    void action.run(async () => {
      const path = '/reviews/' + review.review_id + '/' + name
      await api(project, path, { method: 'POST', headers: { 'If-Match': tag },
        data: { ...data, input_sha256: review.input_sha256, ...decisionReason(name, reason) } })
      refresh()
    })
  }

  return <fieldset disabled={action.busy}>
    <ApproveLabels source={source} send={send} />
    <Actions source={source} canAlign={!!canAlign} change={next => {
      if (next!==mode) setReason('')
      change(next)
    }} />
    {mode && <DecisionForm mode={mode} source={source} send={send} reason={reason} setReason={setReason} />}
    {action.error && <small role="alert">{action.error}</small>}
  </fieldset>
}

function DecisionForm({ mode,source,send,reason,setReason }: {
  mode: string; source: Material; send: Decision['send']; reason: string; setReason: (text: string) => void
}) {
  const props = {source,send,busy:!reason.trim()}
  return <>
    <label>{mode==='trial' ? '校准意见' : '处理理由'}
      <textarea maxLength={2000} value={reason} onChange={e => setReason(e.target.value)} />
    </label>
    {mode==='return' && <Return {...props} />}
    {mode==='align' && <Align {...props} />}
    {mode==='trial' && <button disabled={props.busy} onClick={() => {
      if (window.confirm('向试标员反馈意见并结束本轮试标？完成后本轮只读。')) send('complete-trial',{})
    }}>确认完成试标</button>}
  </>
}

function ApproveLabels({ source, send }: { source: Material; send: Decision['send'] }) {
  if (source.review.phase !== 'LABELING' || source.review.status !== 'OPEN') return null
  return <button onClick={() => {
    if (window.confirm('确认复核完成？标注员将沿用各自的要素。')) send('approve-labels', {})
  }}>批准要素并进入关系阶段</button>
}

function Actions({ source, canAlign, change }: {
  source: Material; canAlign: boolean; change: (mode: string) => void
}) {
  return <>
    {source.review.reason && <small>批准理由 · {source.review.reason}</small>}
    <div className="actions">
      {canAlign && <button onClick={() => change('align')}>编辑统一底稿</button>}
      <TrialAction review={source.review} change={change} />
      <button className="quiet" onClick={() => change('return')}>预览退回影响</button>
    </div>
  </>
}

function TrialAction({review,change}: {review:Material['review']; change:(mode:string)=>void}) {
  if (!review.trial_reason || review.phase!=='RELATING') return null
  return <button onClick={() => change('trial')}>填写校准意见</button>
}

function Return({ source, send, busy }: { source: Material } & Decision) {
  const { review } = source
  const [ids, select] = useState<string[]>([])
  function confirm() {
    const digest = review.status === 'APPROVED' ? { impact_sha256: review.impact_sha256 } : {}
    if (window.confirm('确认退回选中的席位？相关下游尝试将失效，历史快照保留。')) {
      send('return', { ...digest, assignment_ids: ids })
    }
  }
  return <>
    <strong>选择重做席位</strong>
    {review.inputs.map(({ assignment_id: id }, i) => <label key={id} className="check">
      <input type="checkbox" checked={ids.includes(id)}
        onChange={e => select(e.target.checked ? [...ids, id] : ids.filter(x => x !== id))} />退回席位 {i + 1}
    </label>)}
    <small>选中者开启新尝试。本轮后续阶段同时失效，旧快照和冻结原文保留。</small>
    <Impact review={review} />
    <button className="danger" disabled={busy || !ids.length} onClick={confirm}>确认退回</button>
  </>
}

function Impact({ review }: Pick<Material, 'review'>) {
  return <div className="version-list">
    <strong>当前版本清单</strong>
    {review.impact.map(p => <div key={p.progress_id}>
      {stageName(p.phase)} · 席位 {p.slot} · 第 {p.attempt} 次
      <small>尝试 {p.progress_id.slice(0, 8)} · 快照 {p.submission_id?.slice(0, 8) ?? '未提交'}</small>
    </div>)}
  </div>
}

function Align({ source, send, busy }: { source: Material } & Decision) {
  const { review, copies } = source
  const [index, change] = useState(0)
  const [segments, edit] = useState(copies[0].graph.spans)
  const gaps = omissions(review.document, segments)

  function publish() {
    if (!window.confirm('发布统一底稿并开始独立标要素？')) return
    send('align', { segments: segments.map(({ start, end }) => ({ start, end })) })
  }

  return <div className="review-editor segmentation">
    <small>请核对切分边界和遗漏。调整仅在发布后保存。</small>
    <div className="actions">
      {copies.map((c, i) => <button key={c.submission_id} disabled={index === i}
        onClick={() => { change(i); edit(c.graph.spans) }}>采用席位 {i + 1}</button>)}
    </div>
    <SegmentEditor key={index} source={review.document} segments={segments} edit={edit} locked={false} blocked={false} />
    {!!gaps.length && <small>还有 {gaps.length} 处遗漏，请先补齐。</small>}
    <button disabled={busy || !!gaps.length} onClick={publish}>发布统一底稿</button>
  </div>
}
