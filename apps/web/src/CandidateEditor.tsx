import { useEffect, useMemo, useState } from 'react'
import { adopt, relabel, startCandidate, type Decision, type Issue } from './adjudication'
import { Diagram } from './Diagram'
import { ExpertLedger, LedgerHistory } from './ExpertLedger'
import { Signature } from './Signature'
import { LabelEditor } from './LabelEditor'
import { RelationEditor } from './RelationEditor'
import { ReviewDecisions } from './ReviewDecisions'
import { candidateRequest, type Material } from './reviewApi'
import { ApiError, message, type DraftContent } from './projectApi'

type Props = {
  source: Material; project: string; refresh: () => void; setDirty: (dirty: boolean) => void
  update: (source: Material) => void
}
type Draft = { value: DraftContent; decisions: Map<string,Decision> }
type Edit = { draft: Draft; source: Material; change: (next: Draft) => void }

function savedDraft({ review }: Material) {
  if (!review.candidate) return
  const decisions = new Map<string,Decision>()
  for (const item of review.issues) if (item.decision) decisions.set(item.issue_id,item.decision)
  return { value: review.candidate, decisions }
}

function useCandidate({ source, setDirty, project, update }: Props) {
  const { review } = source
  const [local, edit] = useState<Draft>()
  const [consulting, consult] = useState(false)
  const [signing, sign] = useState(false)
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const [latest, compare] = useState<Material>()
  const saved = useMemo(() => savedDraft(source),[source])
  useEffect(() => {
    setDirty(!!local || consulting || signing)
    return () => setDirty(false)
  }, [local,consulting,signing,setDirty])

  function accept(next: Material) {
    update(next)
    edit(undefined)
    warn('')
    compare(undefined)
  }

  async function save() {
    if (!local) return
    lock(true)
    warn('')
    try {
      const data = { ...local.value, decisions: [...local.decisions.values()], input_sha256: review.input_sha256 }
      accept(await candidateRequest(project,source,data))
    } catch (cause) {
      warn(message(cause))
      if (cause instanceof ApiError && cause.status === 412) {
        await candidateRequest(project,source).then(compare).catch(e => warn(message(e)))
      }
    } finally {
      lock(false)
    }
  }
  return { draft: local ?? saved, dirty: !!local, edit, locked: [busy,latest,consulting,signing].some(Boolean),
    error, save, latest, accept, consulting, consult, signing, sign }
}

export function CandidateEditor(props: Props) {
  const { source } = props
  const state = useCandidate(props)
  const { dirty, latest } = state
  if (source.review.status !== 'OPEN') return <ReadOnly source={source} />
  return <>
    <CandidateForm state={state} source={source} />
    {state.error && <small role="alert">{state.error} 本页裁定稿仍保留。</small>}
    {latest && <Conflict latest={latest} accept={state.accept} />}
    {dirty ? <small>请先保存裁定稿，再登记疑难项或确认图示。</small> :
      <ReviewTools state={state} {...props} />}
  </>
}

function ReviewTools({ state,...props }: Props & { state: ReturnType<typeof useCandidate> }) {
  return <>
    {!state.signing && <ExpertLedger {...props} consult={state.consult} />}
    {!state.consulting && <Signature key={props.source.tag} {...props} active={state.signing} sign={state.sign} />}
    {!state.consulting && !state.signing && <ReviewDecisions {...props} />}
  </>
}

function CandidateForm({ source, state }: { source: Material; state: ReturnType<typeof useCandidate> }) {
  const { draft, dirty, locked } = state
  return <fieldset className="review-editor" disabled={locked}>
    <h2>主裁裁定稿 · 审查第 {source.review.revision} 版</h2>
    {draft ? <Editing source={source} draft={draft} change={state.edit} locked={locked} /> :
      <Start source={source} change={state.edit} />}
    {draft && <div className="actions">
      <button disabled={!dirty} onClick={state.save}>保存裁定稿</button>
      <small>{dirty ? '修改仅保留在本页' : '裁定稿已保存'}</small>
    </div>}
  </fieldset>
}

function Start({ source, change }: Omit<Edit,'draft'>) {
  return <>
    <small>选一份要素和关系作为起点。裁定稿使用独立布局，分歧仍需逐项处理。</small>
    <div className="actions">{source.copies.map((c,i) =>
      <button key={c.submission_id} onClick={() => change({ value:startCandidate(c.graph), decisions:new Map() })}>
        从席位 {i+1} 起稿
      </button>)}</div>
  </>
}

function Editing(props: Edit & { locked: boolean }) {
  const { source, draft, change } = props
  const [error, warn] = useState('')
  function attempt(fn: () => Draft) {
    try {
      change(fn())
      warn('')
    } catch (cause) {
      warn((cause as Error).message)
    }
  }
  const editor = { source:source.review.document, value:draft.value, locked:props.locked }
  return <>
    {!!source.review.issues.length && <Decide {...props} attempt={attempt} />}
    {error && <small role="alert">{error}</small>}
    <details><summary>重标要素</summary>
      <LabelEditor {...editor} change={next => attempt(() => ({ ...draft, value:relabel(draft.value,next.graph) }))} />
    </details>
    <RelationEditor {...editor} change={value => attempt(() => ({ ...draft,value }))} />
  </>
}

type DecideProps = Edit & { attempt: (fn: () => Draft) => void }

function Decide(props: DecideProps) {
  const { source, draft } = props
  const { issues, comparison } = source.review
  const [index, select] = useState(0)
  const labels = useMemo(() => {
    const { names } = source
    const rows = new Map(comparison.map(r => [r.object_key,r]))
    return issues.map(item => {
      const row = rows.get(item.object_key)!
      return [row.left,row.right].map((s,i) => s ? names[i].get(s.id) : '缺失').join(' / ')
    })
  },[source,issues,comparison])
  const issue = issues[index]
  return <>
    <label>待处理 {issues.length - draft.decisions.size} / {issues.length}
      <select aria-label="选择分歧" value={index} onChange={e => select(Number(e.target.value))}>
        {issues.map((item,i) => <option key={item.issue_id} value={i}>
          {draft.decisions.has(item.issue_id) ? '已处理' : '待处理'} · {labels[i]}
        </option>)}
      </select>
    </label>
    <Resolve key={source.tag + issue.issue_id} {...props} issue={issue} />
  </>
}

function Resolve({ draft, source, attempt, issue }: DecideProps & { issue: Issue }) {
  const { issue_id, object_key } = issue
  const row = source.review.comparison.find(r => r.object_key === object_key)!
  const previous = draft.decisions.get(issue_id)
  const [reason, setReason] = useState(previous?.reason ?? '')
  function decide(action?: Decision['action'], slot?: number) {
    attempt(() => {
      const decisions = new Map(draft.decisions)
      const item = { issue_id, reason:reason.trim() }
      if (action === 'ADOPT' && slot !== undefined) {
        const origin = source.copies[slot]
        const id = [row.left,row.right][slot]!.id
        decisions.set(issue_id,{ ...item,action,source_submission_id:origin.submission_id,source_object_id:id })
        return { value:adopt(draft.value,origin.graph,id), decisions }
      }
      if (action) decisions.set(issue_id,{ ...item,action })
      else decisions.delete(issue_id)
      return { ...draft,decisions }
    })
  }
  return <>
    {previous && <small>{explain(previous,source)}</small>}
    <label>裁定理由<textarea value={reason} maxLength={2000} onChange={e => setReason(e.target.value)} /></label>
    <small>填写理由后点击处理按钮。采纳关系会补齐嵌套依赖，相关分歧仍须单独处理。手动修改后请重新记录决定。</small>
    <fieldset disabled={!reason.trim()}>
      <div className="actions">
        {[row.left,row.right].map((s,i) => s && <button key={i} onClick={() => decide('ADOPT',i)}>采纳席位 {i+1}</button>)}
        <button className="quiet" onClick={() => decide('EDIT')}>记录手动重标</button>
        {object_key.startsWith('relation:') &&
          <button className="quiet" onClick={() => decide('DISMISS')}>记录舍弃（须先移除）</button>}
      </div>
    </fieldset>
    {previous && <button className="quiet" onClick={() => decide()}>撤回决定并保留图</button>}
  </>
}

function explain(item: Decision, source: Material) {
  const slot = source.copies.findIndex(c => c.submission_id === item.source_submission_id)
  const names = { ADOPT:'采纳席位 ' + (slot+1), EDIT:'手动重标', DISMISS:'舍弃' }
  return names[item.action] + ' · ' + item.reason
}

function ReadOnly({ source }: { source: Material }) {
  const { review } = source
  return <>
    <strong>审查第 {review.revision} 版 · 只读</strong>
    <LedgerHistory source={source} />
    {review.issues.map(i => i.decision && <small key={i.issue_id}>{explain(i.decision,source)}</small>)}
    {review.candidate && <Diagram source={review.document} value={review.candidate} />}
  </>
}

function Conflict({ latest, accept }: { latest: Material; accept: (source: Material) => void }) {
  return <section className="draft-compare">
    <strong>裁定稿已更新，请核对服务器版本</strong>
    <ReadOnly source={latest} />
    <button onClick={() => {
      if (window.confirm('放弃本页修改，在服务器最新版上重做？')) accept(latest)
    }}>采用服务器版本</button>
  </section>
}
