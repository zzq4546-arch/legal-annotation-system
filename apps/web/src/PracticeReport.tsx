import { useEffect, useState } from 'react'
import { api, message, useCreation, type DraftContent } from './projectApi'
import { CreationStatus, ErrorNotice } from './Feedback'
import { descriptions } from './reviewApi'
import { CompareRow, type ComparisonRow } from './FinalComparison'
import { Diagram } from './Diagram'
import type { Entry } from './PracticeHistory'

type Copy = DraftContent & { text: string }
type Feedback = Copy & {
  attempt: Entry; original: string; standard: Copy['graph'] | null; comparison: ComparisonRow[]
  messages: { kind: 'TEACHER_NOTE' | 'REVIEW_REQUEST'; text: string; created_at: string }[]
}
type Props = { project: string | null; entry: Entry; login?: string; changed?: () => void }

function reportPath(root: string, project: string | null, entry: Entry) {
  return !project && entry.released ? root + '/feedback' : root
}

export function PracticeReport({ project, entry, login = '我的练习', changed }: Props) {
  const [data, show] = useState<Copy | Feedback>()
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  const root = (project ? '/practice-submissions/' : '/attempts/') + entry.attempt_id
  const path = reportPath(root, project, entry)
  useEffect(() => {
    const control = new AbortController()
    api<Copy | Feedback>(project, path, { signal: control.signal })
      .then(result => { if (!control.signal.aborted) show(result) })
      .catch(error => { if (!control.signal.aborted) fail(message(error)) })
    return () => control.abort()
  }, [project, path, revision])

  function reload() {
    show(undefined)
    fail('')
    refresh(n => n + 1)
    changed?.()
  }

  return <section>
    <div className="line"><h3>{login} · 第 {entry.attempt_no} 次</h3>
      <button className="quiet" onClick={reload}>刷新答卷</button>
    </div>
    <ErrorNotice error={error} />
    {data && <Answer value={data} />}
    {data && 'attempt' in data && <>
      <Differences data={data} />
      <Messages project={project} root={root} data={data} reload={reload} />
    </>}
  </section>
}

function Answer({ value }: { value: Copy }) {
  const { graph, text } = value
  const names = descriptions(graph)
  return <details>
    <summary>本次作答与图示 · 只读</summary>
    <div className="reading">{text}</div>
    {graph.spans.map(s => <p key={s.id}>{names.get(s.id)} [{s.start}, {s.end}) {text.slice(s.start,s.end)}</p>)}
    <Diagram value={value} source={{ text, reasoning_span: { start: 0, end: text.length } }} />
  </details>
}

function Differences({ data }: { data: Feedback }) {
  const [only, filter] = useState(false)
  const { standard, original, comparison } = data
  if (data.attempt.manual_only) return <>
    <p>副本无法可靠对应原文，本次仅提供人工反馈。</p>
    {standard && <details><summary>教师参考答案</summary>
      <Answer value={{ text: original, graph: standard, layout: {} }} />
    </details>}
  </>
  if (!standard) return null
  const names = [descriptions(data.graph), descriptions(standard)]
  const changes = comparison.filter(row => row.differences.length)
  return <>
    <label className="check"><input type="checkbox" checked={only} onChange={e => filter(e.target.checked)} />
      只看差异 · {changes.length} 处</label>
    <div className="comparison">
      <div className="pair"><strong>本次作答</strong><strong>标准答案</strong></div>
      {(only ? changes : comparison).map(row => <CompareRow key={row.object_key} row={row}
        text={original} names={names} highlight />)}
    </div>
  </>
}

function Messages({ project, root, data, reload }: {
  project: string | null; root: string; data: Feedback; reload: () => void
}) {
  const [text, edit] = useState('')
  const label = project ? '添加评语' : '申请复核'
  const action = useCreation<void>(project, root + (project ? '/notes' : '/review-requests'), reload)
  return <>
    <h3>评语与复核</h3>
    {!data.attempt.released && <small>评语将在截止后对学生可见。</small>}
    {data.messages.map((m,i) => <div key={i} className="row">
      <small>{m.kind === 'TEACHER_NOTE' ? '教师评语' : '复核申请'} · {new Date(m.created_at).toLocaleString()}</small>
      <div className="reading">{m.text}</div>
    </div>)}
    <label>{label}<textarea value={text} maxLength={2000} disabled={action.pending}
      onChange={e => edit(e.target.value)} /></label>
    <button disabled={action.pending || !text.trim()} onClick={() => action.send({ text })}>{label}</button>
    <CreationStatus action={action} label={label} />
  </>
}
