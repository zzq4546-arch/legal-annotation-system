import type { TrialInfo } from './projectApi'
import type { Material } from './reviewApi'
import { SnapshotView } from './Submit'
import { ReviewDecisions } from './ReviewDecisions'

export function TrialNote({trial_reason,trial_feedback}: Partial<TrialInfo>) {
  if (!trial_reason) return null
  return <div className="draft-bar">
    <strong>单人试标 · 仅供校准</strong>
    <small>试标原因　{trial_reason}</small>
    {trial_feedback && <div>校准意见　{trial_feedback}</div>}
  </div>
}

type Props = { source:Material; project:string; refresh:()=>void; completed:boolean }

export function TrialReview({source,project,refresh,completed}: Props) {
  const {review,copies} = source
  if (copies.length!==1) return <small role="alert">试标应只有一份提交，请重新核对。</small>
  return <section>
    <h2>单人试标复核</h2>
    <small>快照 {copies[0].submission_id} · 不计算双人一致率，不生成正式定稿。</small>
    <SnapshotView item={copies[0]} document={review.document} />
    <Outcome source={source} project={project} refresh={refresh} completed={completed} />
  </section>
}

function Outcome({completed,source,project,refresh}: Props) {
  const {review} = source
  if (review.status==='SUPERSEDED') return <small>历史试标 · 已失效</small>
  if (completed) return <div>{review.phase==='RELATING' ? '校准意见' : '批准理由'}　{review.reason}</div>
  return <ReviewDecisions source={source} project={project} refresh={refresh} />
}
