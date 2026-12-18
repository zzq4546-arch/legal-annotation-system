import { useEffect, useState } from 'react'
import { FinalComparison } from './FinalComparison'
import { TrialReview } from './TrialReview'
import { LabelComparison } from './LabelEditor'
import { ReviewDecisions } from './ReviewDecisions'
import { CandidateEditor } from './CandidateEditor'
import { message, type Work } from './projectApi'
import { loadReview, stageName, type Material, type Metric } from './reviewApi'
import type { Span } from './segments'

type Props = {
  initialReview?: string
  project: string; work: Work; refresh: () => void; canLeave: () => boolean; setDirty: (dirty: boolean) => void
}

export function ReviewPane(props: Props) {
  const { work } = props
  const [history, change] = useState(() => work.review_history?.find(item =>
    item.id===props.initialReview && item.status==='APPROVED')?.id ?? '')
  function select(id: string) {
    if (props.canLeave()) change(id)
  }
  const id = history || work.current_review_id
  return <>
    {work.segment_review_id && <button className="quiet" onClick={() => select(history ? '' : work.segment_review_id!)}>
      {history ? '返回当前阶段' : '查看统一切分与重做影响'}
    </button>}
    <ReviewHistory list={work.review_history} id={history} select={select} />
    <ReviewDetail key={id} {...props} id={id} />
  </>
}

function ReviewHistory({ list, id, select }: { list: Work['review_history']; id: string; select: (id: string) => void }) {
  if (!list?.length) return null
  return <label>历次审查<select value={id} onChange={e => select(e.target.value)}>
    <option value="">当前阶段</option>
    {list.map(item => <option key={item.id} value={item.id}>
      {stageName(item.phase)} · {item.status === 'APPROVED' ? '已批准' : '已失效'} · {item.id.slice(0,8)}
    </option>)}
  </select></label>
}

function ReviewDetail({ project, work, refresh, id, setDirty }: Props & { id: string | null }) {
  const [source, setSource] = useState<Material>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!id) return
    const control = new AbortController()
    loadReview(project, id, control.signal).then(data => {
      if (!control.signal.aborted) setSource(data)
    }).catch(cause => {
      if (!control.signal.aborted) setError(message(cause))
    })
    return () => control.abort()
  }, [project, id])
  if (work.paused) return <small>轮次暂停，审查暂不可用。</small>
  if (!id) return <Waiting trial={!!work.trial_reason} />
  if (source?.review.review_id !== id) return <ReviewLoading error={error} />
  if (source.review.trial_reason) return <TrialReview source={source} project={project} refresh={refresh}
    completed={work.stage==='TRIAL_COMPLETED'} />
  return <>
    <ReviewContent source={source} />
    <Decisions source={source} project={project} refresh={refresh} setDirty={setDirty} update={setSource}
      finalized={!!work.result_id} />
  </>
}

function Decisions(props: Pick<Props, 'project' | 'refresh' | 'setDirty'> & {
  source: Material; update: (source: Material) => void; finalized: boolean
}) {
  const { source } = props
  const { review } = source
  if (review.phase === 'RELATING') return <CandidateEditor {...props} />
  if (review.status === 'SUPERSEDED') return <strong>历史审查 · 已失效，仅供复查</strong>
  if (props.finalized) return <strong>已定稿 · 历史审查只读</strong>
  return <ReviewDecisions {...props} />
}

function ReviewLoading({error}: {error:string}) {
  return <small>{error || '正在核对审查输入…'}</small>
}

function Waiting({ trial }: { trial: boolean }) {
  return <small>{trial ? '等待试标员提交。' : '等待收齐两份有效提交。'}</small>
}

function ReviewContent({ source }: { source: Material }) {
  if (source.review.phase === 'LABELING') return <LabelComparison source={source} />
  if (source.review.phase === 'RELATING') return <FinalComparison source={source} />
  return <Comparison source={source} />
}

function score(metric: Metric, status: string) {
  const { matched, denominator, passes, metric_version } = metric
  const rate = (matched * 100 / denominator).toFixed(2)
  return <div className="draft-bar" data-warning={!passes}>
    <strong>完整区间一致率 {matched}/{denominator} · {rate}%</strong>
    <small>{metric_version} · 以较多的一份为分母，须严格超过 80%。</small>
    {status === 'OPEN' && <div>{passes ? '可由主裁统一切分' : '未超过 80%，请退回修正'}</div>}
  </div>
}

const bounds = (s: Span) => '[' + s.start + ', ' + s.end + ')'

function Comparison({ source }: { source: Material }) {
  const { review, copies } = source
  const [diff, filter] = useState(false)
  const sets = copies.map(c => new Set(c.graph.spans.map(bounds)))
  return <>
    {review.segmentation_metric && score(review.segmentation_metric, review.status)}
    <label><input type="checkbox" checked={diff} onChange={e => filter(e.target.checked)} />仅看差异</label>
    <div className="pair">
      {copies.map((c, i) => <div key={c.submission_id} className="version-list">
        <strong>席位 {i + 1} · {c.graph.spans.length} 段</strong>
        <small>快照 {c.submission_id.slice(0, 8)}</small>
        {c.graph.spans.filter(s => !diff || !sets[1 - i].has(bounds(s))).map(s =>
          <div key={s.id}><small>{sets[1 - i].has(bounds(s)) ? '相同' : '差异'} {bounds(s)}</small>
            {review.document.text.slice(s.start, s.end)}</div>)}
      </div>)}
    </div>
  </>
}
