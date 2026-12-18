import { useState, type FormEvent } from 'react'
import { message } from './projectApi'
import { reviewAction, type ExpertEvent, type Material } from './reviewApi'

type Task = { step: ExpertEvent['step']; id?: string; question?: string }
type Props = { project: string; source: Material; update: (next: Material) => void; consult: (value: boolean) => void }

function cases(source: Material) {
  const groups = new Map<string,ExpertEvent[]>()
  for (const event of source.review.expert_events) {
    const group = groups.get(event.case_id) ?? []
    group.push(event)
    groups.set(event.case_id,group)
  }
  return [...groups.values()]
}

function targets({ review, names }: Material) {
  const result = new Map([['GRAPH','整张图']])
  review.comparison.forEach((row,i) => {
    const label = row.left ? names[0].get(row.left.id) : names[1].get(row.right!.id)
    result.set(row.object_key,(i+1) + ' · ' + label)
  })
  return result
}

function describe(event: ExpertEvent, labels: Map<string,string>) {
  switch (event.step) {
    case 'OPEN': return <><strong>{labels.get(event.details.object_key)} · {event.details.question}</strong>
      <div>依据　{event.details.basis}</div></>
    case 'OPINION': return <><div>{event.details.meeting_date} · {event.details.participants}</div>
      <div>意见　{event.details.opinion}</div></>
    default: return <div>{event.details.adopted ? '采纳' : '不采纳'} · {event.details.reason}</div>
  }
}

export function LedgerHistory({ source, start }: { source: Material; start?: (task: Task) => void }) {
  const labels = targets(source)
  return <div className="ledger">{cases(source).map(group => {
    const first = group[0]
    const last = group[group.length-1]
    return <section key={last.case_id} className="draft-bar">
      {group.map(e => <div key={e.revision}>{describe(e,labels)}
        <small>第 {e.revision} 版 · {new Date(e.recorded_at).toLocaleString()} · 登记人 {e.author_id}</small>
      </div>)}
      {last.step !== 'RESOLVE' && first.step === 'OPEN' &&
        <NextStep start={start} last={last} saved={!!source.review.candidate} question={first.details.question} />}
    </section>
  })}</div>
}

function NextStep({ start,last,saved,question }: {
  start?: (task: Task) => void; last: ExpertEvent; saved: boolean; question: string
}) {
  const waiting = last.step === 'OPEN'
  const label = waiting ? '登记专家意见' : '记录处理结论'
  if (!start) return <small>待{label}</small>
  if (!waiting && !saved) return <small>保存裁定稿后可记录处理结论。</small>
  return <button onClick={() => start({ step:waiting ? 'OPINION' : 'RESOLVE', id:last.case_id,question })}>{label}</button>
}

function Fields({ task, source }: { task: Task; source: Material }) {
  if (task.step === 'OPEN') return <>
    <label>关联对象<select name="object_key">{[...targets(source)].map(([key,name]) =>
      <option key={key} value={key}>{name}</option>)}</select></label>
    <label>疑难问题<textarea name="question" required maxLength={2000} /></label>
    <label>问题依据<textarea name="basis" required maxLength={2000} /></label>
  </>
  if (task.step === 'OPINION') return <>
    <label>参会者<input name="participants" required maxLength={500} /></label>
    <label>会商日期<input name="meeting_date" type="date" required /></label>
    <label>专家意见<textarea name="opinion" required maxLength={2000} /></label>
  </>
  return <>
    <small>本操作只记录结论。需改图时，请先取消并修改、保存裁定稿。</small>
    <label>采纳动作<select name="adopted" required defaultValue="">
      <option value="" disabled>请选择</option><option value="yes">采纳</option><option value="no">不采纳</option>
    </select></label>
    <label>处理理由<textarea name="reason" required maxLength={2000} /></label>
  </>
}

export function ExpertLedger({ project,source,update,consult }: Props) {
  const [task, setTask] = useState<Task>()
  const [error, warn] = useState('')
  const [busy, lock] = useState(false)
  function start(next?: Task) {
    setTask(next)
    consult(!!next)
    warn('')
  }
  async function send(action: string, data: object) {
    lock(true)
    consult(true)
    try {
      update(await reviewAction(project,source,action,data))
      start()
    } catch (cause) {
      warn(message(cause))
      consult(!!task)
    } finally {
      lock(false)
    }
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!task) return
    const fields: Record<string,unknown> = Object.fromEntries(new FormData(e.currentTarget))
    if (task.step === 'RESOLVE') fields.adopted = fields.adopted === 'yes'
    void send('expert-events',{ ...fields,step:task.step,case_id:task.id })
  }
  const pending = cases(source).filter(group => group[group.length-1].step !== 'RESOLVE').length
  return <fieldset className="ledger" disabled={busy}>
    <h2>疑难台账 · 未决 {pending} 项</h2>
    <LedgerHistory source={source} start={task ? undefined : start} />
    {task ? <form onSubmit={save}>
      {task.question && <strong>当前问题　{task.question}</strong>}
      <Fields task={task} source={source} />
      <div className="actions"><button type="submit">保存台账</button>
        <button type="button" className="quiet" onClick={() => start()}>取消登记</button></div>
    </form> : <>
      <button className="quiet" onClick={() => start({step:'OPEN'})}>新增疑难项</button>
      <Confirmation source={source} pending={pending} confirm={() => send('confirm-diagram',{})} />
    </>}
    {error && <small role="alert">{error}</small>}
  </fieldset>
}

function Confirmation({ source,pending,confirm }: { source: Material; pending: number; confirm: () => void }) {
  const { review } = source
  if (review.diagram_checked_revision === review.revision) return <strong>图示已确认，尚未签发。</strong>
  if (pending) return <small>请处理全部疑难项后再确认图示。</small>
  if (!review.candidate) return <small>请先保存裁定稿。</small>
  if (review.issues.some(i => !i.resolved)) return <small>请处理全部分歧后再确认图示。</small>
  return <button onClick={confirm}>确认裁定图示</button>
}
