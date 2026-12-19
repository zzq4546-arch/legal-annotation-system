import { useEffect, useState } from 'react'
import type { Source } from './segments'
import { SegmentText } from './SegmentText'
import { InitialCut, type PreviewOptions } from './InitialCut'
import { AddForm, RevisionForm } from './SegmentForms'
import { createSegment, insertSegment, revise, type Revision, type Segment, type Span } from './segments'

type Props = {
  source: Source
  segments: Segment[]
  edit: (value: Segment[]) => void
  heading?: string
  blocked: boolean
  locked: boolean
}

type Undo = { segments: Segment[]; active: string; label: string }
type Focus = { id: string; target: 'entry' | 'segment' }
const operations = { resize: '修改边界', split: '拆分', merge: '合并' }

export function SegmentEditor({ heading = '文书原文', source, segments, edit, blocked, locked }: Props) {
  const [selection, select] = useState<Span | null>(null)
  const [focus, setFocus] = useState<Focus>({ id: '', target: 'segment' })
  const [undo, setUndo] = useState<Undo>()
  const [revision, setRevision] = useState<Revision>()
  // 焦点复查会暂时卸载两栏。保留已取消的勾选，复查后不能自动重新全选。
  const [preview, setPreview] = useState<PreviewOptions>()
  const index = segments.findIndex(item => item.id === focus.id)

  function locate(id: string, target: Focus['target']) {
    setRevision(undefined)
    select(null)
    setFocus({ id, target })
  }

  useEffect(() => {
    if (!focus.id || blocked) return
    const element = document.getElementById(focus.target + '-' + focus.id)
    element?.scrollIntoView({ block: 'nearest' })
  }, [focus, blocked])

  // 每次确认只上报一份完整区间列表。撤销也走同一个保存队列，保留改动前的所有 ID。
  function commit(next: Segment[], id: string, label?: string) {
    if (locked || next === segments) return
    setUndo(label ? { segments, active: focus.id, label } : undefined)
    setPreview(undefined)
    locate(id, 'segment')
    window.getSelection()?.removeAllRanges()
    edit(next)
  }

  function add(span: Span) {
    const item = createSegment(span)
    commit(insertSegment(segments, item), item.id, '添加')
  }

  function apply(change: Revision) {
    commit(revise(source, segments, index, change), focus.id, operations[change.kind])
  }

  function pick(span: Span | null) {
    if (!revision) return select(span)
    if (!span) return
    if (revision.kind === 'resize') setRevision({ kind: 'resize', span })
    if (revision.kind === 'split') setRevision({ kind: 'split', at: span.end })
  }

  if (blocked) return null
  return <fieldset disabled={locked} className="edit-fields">
    {preview
      ? <InitialCut source={source} segments={segments} options={preview} change={setPreview}
          cancel={() => setPreview(undefined)}
          accept={(next, id) => commit(next, id, '初切')} />
      : <div className="columns">
          <section>
            <div className="line">
              <div><h2>{heading}</h2><small>拖选文字添加区间，或先预览建议的切分位置。</small></div>
              <button className="quiet" onClick={() => setPreview({ onlyPeriod: false, excluded: new Set() })} aria-label="初切建议" title="预览建议的切分位置，确认后才会应用">初切建议</button>
            </div>
            <SegmentText source={source} segments={segments} active={focus.id} select={pick}
              locate={id => locate(id, 'entry')} />
            {revision
              ? <RevisionForm source={source} segments={segments} index={index} revision={revision}
                  change={setRevision} apply={apply} cancel={() => setRevision(undefined)} />
              : <AddForm source={source} segments={segments} selection={selection} select={select} add={add} />}
          </section>
          <SegmentList text={source.text} segments={segments} index={index} undo={undo}
            restore={previous => commit(previous.segments, previous.active)}
            locate={id => locate(id, 'segment')} change={setRevision}
            remove={id => commit(segments.filter(item => item.id !== id), '', '删除')} />
        </div>}
  </fieldset>
}

type ListProps = {
  text: string
  segments: Segment[]
  index: number
  undo?: Undo
  restore: (previous: Undo) => void
  locate: (id: string) => void
  change: (revision: Revision) => void
  remove: (id: string) => void
}

function SegmentList({ text, segments, index, undo, restore, locate, change, remove }: ListProps) {
  return <section>
    <div className="line">
      <h2>我的区间 · {segments.length}</h2>
      {undo && <button className="quiet" onClick={() => restore(undo)}>撤销{undo.label}</button>}
    </div>
    <SegmentTools segments={segments} index={index} change={change} />
    <div className="segment-list">
      {segments.map((item, i) => <SegmentRow key={item.id} item={item} index={i} selected={index === i}
        text={text} locate={locate} remove={remove}/>)}
    </div>
  </section>
}

function SegmentRow({ item, index, selected, text, locate, remove }: {
  item: Segment; index: number; selected: boolean; text: string
  locate: (id: string) => void; remove: (id: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const content = text.slice(item.start, item.end)
  const long = content.length > 96
  return <div className="segment-row" id={'entry-' + item.id} data-selected={selected}>
    <button type="button" className="choice segment-main" aria-pressed={selected} onClick={() => locate(item.id)}>
      <span className="segment-label-line">区间 {index + 1} · [{item.start}, {item.end})</span>
      <span className="segment-body-text"><span className={long && !expanded ? 'is-clamped' : ''}>{content}</span></span>
    </button>
    <button type="button" className="danger segment-remove" aria-label={'删除区间 ' + (index + 1)}
      onClick={() => remove(item.id)}>删除</button>
    {long && <button type="button" className="text-button segment-expand" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? '收起' : '展开全文'}</button>}
  </div>
}

function SegmentTools({ segments, index, change }: Pick<ListProps, 'segments' | 'index' | 'change'>) {
  if (!segments.length) return <div className="empty">暂无区间</div>
  const item = segments[index]
  if (!item) return null
  return <div className="segment-tools">
    <small>已选区间 {index + 1} · [{item.start}, {item.end})</small>
    <div className="actions">
      <button className="quiet" onClick={() => change({ kind: 'resize', span: item })}>修改边界</button>
      <button className="quiet" onClick={() => change({ kind: 'split', at: NaN })}>拆分</button>
      <button className="quiet" disabled={!segments[index + 1]}
        onClick={() => change({ kind: 'merge' })}>与下段合并</button>
    </div>
  </div>
}
