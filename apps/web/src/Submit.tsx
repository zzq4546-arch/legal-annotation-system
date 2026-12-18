import { useEffect, useRef, useState } from 'react'
import { api, ApiError, message, type Assignment, type DraftContent } from './projectApi'
import { Diagram } from './Diagram'
import { needsNote } from './graphLayout'
import { incomplete, numbers } from './labels'
import { omissions } from './segments'
import type { DraftState } from './useDraft'

type Props = {
  project: string
  path: string
  assignment: Assignment
  draft: DraftState
  lock: (busy: boolean) => void
  close: (reason?: string) => void
}

const namesByPhase: Record<string, string> = { SEGMENTING: '提交切分', LABELING: '提交要素', RELATING: '提交关系与图示' }

type Request = { key: string; tag: string }

function unavailable(draft: DraftState) {
  return draft.locked || draft.offline || draft.dirty || draft.activity !== 'idle'
}

export function canSubmit(draft: DraftState) {
  return !unavailable(draft) && !draft.recovery && !!draft.base?.etag
}

// 只提交已确认保存的修订。网络结果不明时冻结编辑，保留原键和版本供重试。
export function Submit(props: Props) {
  const [proof, confirm] = useState<DraftContent>()
  const relation = props.assignment.my_progress.phase === 'RELATING'
  const value = props.draft.value
  const checked = relation && proof === value
  return <>
    {relation && <ConfirmDiagram draft={props.draft} checked={checked} confirm={confirm} />}
    <SubmitStage {...props} confirmed={checked} />
  </>
}

export function ConfirmDiagram({ draft, checked, confirm }: {
  draft: DraftState; checked: boolean; confirm: (value?: DraftContent) => void
}) {
  const value = draft.value!
  const missing = needsNote(value.graph) && !String(value.layout.review_note ?? '').trim()
  return <label className="check">
    <input type="checkbox" checked={checked} disabled={missing || !canSubmit(draft)}
      onChange={e => confirm(e.target.checked ? value : undefined)} />已核对当前图示的符号、方向、嵌套和遗漏
  </label>
}

function readyForSubmit(draft: DraftState, missing: number, phase: string, confirmed: boolean) {
  if (phase === 'RELATING' && !confirmed) return false
  return canSubmit(draft) && !missing
}

function SubmitStage({ project, path, assignment, draft, lock, close, confirmed }: Props & { confirmed: boolean }) {
  const [pending, setPending] = useState<Request>()
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const submitButton = useRef<HTMLButtonElement>(null)
  const gaps = omissions(assignment.document, draft.segments)
  const missing = assignment.my_progress.phase === 'LABELING' ? draft.segments.filter(incomplete).length : 0
  const ready = readyForSubmit(draft, gaps.length + missing, assignment.my_progress.phase, confirmed)
  const label = namesByPhase[assignment.my_progress.phase]

  function finish() {
    lock(false)
    setPending(undefined)
  }

  function report(cause: unknown) {
    setError(message(cause))
    if (!(cause instanceof ApiError) || cause.status >= 500) return
    finish()
    if (cause.status === 412) void draft.compare()
  }

  function send() {
    if (!ready || busy) return
    if (pending) return post(pending)
    setConfirming(true)
  }

  function accept() {
    if (!ready || busy) return setConfirming(false)
    setConfirming(false)
    return post({ key: crypto.randomUUID(), tag: draft.base!.etag! })
  }

  function cancel() {
    setConfirming(false)
    window.requestAnimationFrame(() => submitButton.current?.focus())
  }

  async function post(req: Request) {
    setPending(req)
    setBusy(true)
    setError('')
    lock(true)
    try {
      await api(project, path.replace(/draft$/, 'submit'), {
        method: 'POST', key: req.key, headers: { 'If-Match': req.tag }, data: { diagram_confirmed: confirmed },
      })
      finish()
      close()
    } catch (cause) {
      report(cause)
    } finally {
      setBusy(false)
    }
  }

  return <section className="submission">
    <div className="line">
      <Check assignment={assignment} draft={draft} gaps={gaps} missing={missing} />
      <button ref={submitButton} disabled={!ready || busy} onClick={send}>{pending ? '核对提交结果' : label}</button>
    </div>
    {confirming && <ConfirmSubmit label={label} ready={ready} busy={busy} accept={accept} cancel={cancel}/>}
    <SubmitError error={error} pending={pending} />
  </section>
}

function ConfirmSubmit({ label, ready, busy, accept, cancel }: {
  label: string; ready: boolean; busy: boolean; accept: () => void; cancel: () => void
}) {
  return <div className="submit-confirm" role="group" aria-label="确认提交">
    <div>
      <strong>确认{label}？</strong>
      <small>提交后此版本只读，需主裁退回后才能修改。</small>
    </div>
    <div className="actions">
      <button type="button" autoFocus disabled={busy || !ready} onClick={accept}>确认提交</button>
      <button type="button" className="quiet" disabled={busy} onClick={cancel}>取消</button>
    </div>
  </div>
}

function SubmitError({ error, pending }: { error: string; pending?: Request }) {
  return error && <small role="alert">{error} {pending ? '请用原请求核对结果。' : '请核对当前版本。'}</small>
}

function Check({ assignment, draft, gaps, missing }: Pick<Props, 'assignment' | 'draft'> & { gaps: ReturnType<typeof omissions>; missing: number }) {
  if (missing) return <small>还有 {missing} 个区间待标注或细分。</small>
  if (!gaps.length) return <small>{canSubmit(draft) ? '已覆盖说理范围，提交后只读。' : '请等待草稿保存完成。'}</small>
  return <details>
    <summary>还有 {gaps.length} 处未划框文字</summary>
    <div className="gap-list">
      {gaps.map(({ start, end }) => <div key={start}>[{start}, {end}) {assignment.document.text.slice(start, end)}</div>)}
    </div>
    <small>可以添加区间或调整现有边界，空白间隔无需处理。</small>
  </details>
}

export type Snapshot = DraftContent & { submission_id: string; draft_revision: number; phase: string; submitted_at: string }

export function Submitted({ project, assignment, id }: { project: string; assignment: Assignment; id: string }) {
  const [item, setItem] = useState<Snapshot>()
  const [error, setError] = useState('')
  useEffect(() => {
    const control = new AbortController()
    api<Snapshot>(project, '/submissions/' + id, { signal: control.signal })
      .then(setItem).catch(cause => { if (!control.signal.aborted) setError(message(cause)) })
    return () => control.abort()
  }, [project, id])
  if (!item || item.submission_id !== id) return <small>{error || '正在读取提交…'}</small>
  return <SnapshotView item={item} document={assignment.document} />
}

export function SnapshotView({ item,document }: { item: Snapshot; document: Assignment['document'] }) {
  const names = numbers(item.graph.spans)
  return <div>
    <strong>已提交 · 第 {item.draft_revision} 版 · 只读</strong>
    {item.phase === 'RELATING' && <Diagram source={document} value={item} />}
    <div className="version-list">
      {item.graph.spans.map((s, i) => <div key={s.id}>{names[i]} {s.label} [{s.start}, {s.end}) {document.text.slice(s.start, s.end)}</div>)}
    </div>
  </div>
}
