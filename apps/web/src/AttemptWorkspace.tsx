import { useEffect, useState } from 'react'
import { PracticeSubmit } from './PracticeSubmit'
import { DraftPanel } from './DraftWorkspace'
import { useDraft, type DraftState } from './useDraft'
import { SegmentEditor } from './SegmentEditor'
import { LabelEditor } from './LabelEditor'
import { RelationEditor } from './RelationEditor'
import { incomplete } from './labels'
import { Diagram } from './Diagram'
import { omissions, type Source } from './segments'
import { replaceText } from './practiceEdit'
import type { DraftContent } from './projectApi'
import type { Draft } from './draftApi'

type Props = { id: string; short?: boolean; done: () => void; original: string; setDirty: (dirty: boolean) => void }
type EditProps = Props & {
  draft: DraftState; value: DraftContent; choose: (latest: Draft, keepCopy: boolean) => void
}

function practicePanelPhase(writing: boolean, stage: string) {
  return writing ? 'SEGMENTING' : practicePhase(stage)
}

function canLocatePractice(writing: boolean, stage: string) {
  return !writing && stage === '关系与图示'
}

function practicePhase(stage: string) {
  if (stage === '切分') return 'SEGMENTING'
  if (stage === '要素') return 'LABELING'
  return 'RELATING'
}

export function AttemptWorkspace(props: Props) {
  const { id, original, setDirty } = props
  const draft = useDraft(null, '/attempts/' + id, null, false)
  const [key, reset] = useState(0)
  const [typing, editText] = useState(false)
  const dirty = draft.dirty || typing
  useEffect(() => {
    setDirty(dirty)
    return () => setDirty(false)
  }, [dirty, setDirty])

  function choose(latest: Draft, keep: boolean) {
    if (keep) draft.redo(latest)
    else draft.restore(latest)
    editText(false)
    reset(n => n + 1)
  }

  if (draft.rejection) return <section role="alert">{draft.rejection}<button onClick={props.done}>查看练习历史</button></section>
  return <div className="segmentation">
    {draft.base?.manual_only && <small>上次保存的正文或区间无法可靠对应原文，需人工反馈。</small>}
    {draft.value && <EditorChoice key={key} {...props} draft={draft} value={draft.value} setDirty={editText} choose={choose}/>}
  </div>
}

function EditorChoice(props: EditProps) {
  return props.short ? <ShortPractice {...props}/> : <PracticeEditor {...props}/>
}

function ShortPractice({ draft, value, original, id, done, choose, setDirty }: EditProps) {
  const graph = value.graph
  const [busy, setBusy] = useState(false)
  const source = { text: original, reasoning_span: { start: 0, end: original.length } }
  const propositions = graph.spans.filter(span => span.kind === 'proposition')
  function connect(from: typeof propositions[number], to: typeof propositions[number]) {
    const relation = { id: crypto.randomUUID(), type: 'S' as const, unit_id: from.unit_id!, args: [from.id, to.id] }
    draft.change({ ...value, graph: { ...graph, relations: [relation] } })
  }
  return <>
    <DraftPanel draft={draft} outdated={false} text={original} choose={choose} phase="RELATING"/>
    <fieldset disabled={draft.locked || busy}>
      <legend>选择支持方向</legend>
      <ol>{propositions.map(span => <li key={span.id}>{original.slice(span.start, span.end)}</li>)}</ol>
      <div className="actions">{propositions.map((from,index) => {
        const to = propositions[1-index]
        return <button type="button" key={from.id} aria-pressed={graph.relations[0]?.args[0] === from.id}
          onClick={() => connect(from,to)}>命题 {index+1} 支持命题 {2-index}</button>
      })}</div>
      <Diagram source={source} value={value}/>
    </fieldset>
    <div className="submission-end" tabIndex={-1} aria-label="提交区">
      {graph.relations.length === 1 && <PracticeSubmit draft={draft} id={id} done={done}
        lock={state => { setBusy(state); setDirty(state) }}/>}
    </div>
  </>
}

function PracticeEditor({ draft, value, original, id, done, setDirty: editing, choose }: EditProps) {
  const [pending, lock] = useState(false)
  function submitting(state: boolean) {
    lock(state)
    editing(state)
  }
  const [stage, select] = useState('切分')
  const [writing, write] = useState(false)
  const text = value.text!
  const source = { text, reasoning_span: { start: 0, end: text.length } }
  const reason = relationBlock(value, source)

  function finish(next?: DraftContent) {
    if (next) draft.change(next)
    write(false)
    editing(false)
    select('切分')
  }

  return <>
    <DraftPanel draft={draft} outdated={false} text={original} choose={choose}
      phase={practicePanelPhase(writing, stage)} locateSubmit={canLocatePractice(writing, stage)}/>
    {writing ? <ChangeText value={value} original={original} locked={draft.locked} finish={finish} /> : <>
    <div inert={pending}>
    <section>
      <div className="line">
        <div><strong>我的练习副本</strong><small>{text === original ? '正文与样例相同' : '已改文，仅影响本人副本'}</small></div>
        <button className="quiet" disabled={draft.locked} onClick={() => { write(true); editing(true) }}>修改副本正文</button>
      </div>
      <div className="actions">
        {['切分', '要素', '关系与图示'].map(name => <button key={name} aria-pressed={stage === name}
          disabled={name === '关系与图示' && !!reason} onClick={() => select(name)}>{name}</button>)}
        <small>{reason}</small>
      </div>
    </section>
    <PracticeStage draft={draft} value={value} source={source} stage={stage} />
    </div>
    <div className="submission-end" tabIndex={-1} aria-label="提交区">
      {stage === '关系与图示' && <PracticeSubmit draft={draft} id={id} done={done} lock={submitting} />}
    </div>
    </>}
  </>
}

function relationBlock(value: DraftContent, source: Source) {
  if (omissions(source, value.graph.spans).length) return '补齐切分后可进入关系阶段。'
  if (value.graph.spans.some(incomplete)) return '请先完成要素标签。'
  return ''
}

function PracticeStage({ draft, value, source, stage }: {
  draft: DraftState; value: DraftContent; source: Source; stage: string
}) {
  const locked = draft.locked
  function revise(next: DraftContent) {
    if (value.graph.relations.length && !window.confirm('重改切分或要素会清空本副本的关系和布局，确定继续吗？')) return
    draft.change({ ...next, text: source.text, graph: { ...next.graph, relations: [] }, layout: {} })
  }
  if (stage === '切分') return <SegmentEditor heading="副本正文" source={source} segments={draft.segments}
    edit={spans => revise({ ...value, graph: { ...value.graph, spans } })} blocked={false} locked={locked} />
  if (stage === '要素') return <LabelEditor heading="本人切分" source={source} value={value} change={revise} locked={locked} />
  return <RelationEditor source={source} value={value} locked={locked}
    change={next => draft.change({ ...next, text: source.text })} />
}

type TextProps = {
  value: DraftContent; original: string; locked: boolean; finish: (next?: DraftContent) => void
}

function ChangeText({ value, original, locked, finish }: TextProps) {
  const [text, type] = useState(value.text!)
  function apply() {
    const next = replaceText(value, text)
    const lost = value.graph.spans.length - next.graph.spans.length
    if ((lost || value.graph.relations.length) &&
      !window.confirm('改文将移除 ' + lost + ' 个无法定位的区间，并清空关系和布局。确定应用吗？')) return
    finish(next)
  }
  return <section>
    <label>个人副本正文<textarea rows={9} disabled={locked} value={text} onChange={e => type(e.target.value)} /></label>
    <small>点「应用改文」后才会自动保存。保留可定位的首尾区间与标签，改文会清空关系和布局。无法稳定对应原文时需人工反馈。</small>
    <div className="actions">
      <button disabled={locked || !text.trim() || text === value.text} onClick={apply}>应用改文</button>
      <button className="quiet" disabled={locked} onClick={() => type(original)}>填入样例原文</button>
      <button className="quiet" onClick={() => finish()}>取消改文</button>
    </div>
  </section>
}
