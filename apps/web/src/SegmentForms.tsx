import { useEffect, useMemo, useRef, useState } from 'react'
import { revisionError, selectionError, touchesCluster, type Revision, type Segment, type Source, type Span } from './segments'
import { commaHints, splitAdvice } from './suggestions'

type Context = { source: Source; segments: Segment[] }
type BoundsProps = { selection: Span | null; select: (span: Span) => void }
type AddProps = Context & BoundsProps & { add: (span: Span) => void }

function fieldValue(position: number) {
  return Number.isNaN(position) ? '' : position
}

function Bounds({ selection, select }: BoundsProps) {
  const { start, end } = selection ?? { start: NaN, end: NaN }
  return <>
    <label>起点<input type="number" value={fieldValue(start)}
      onChange={event => select({ start: event.target.valueAsNumber, end })} /></label>
    <label>终点（不含）<input type="number" value={fieldValue(end)}
      onChange={event => select({ start, end: event.target.valueAsNumber })} /></label>
  </>
}

export function AddForm({ source, segments, selection, select, add }: AddProps) {
  const error = selection ? selectionError(source, selection, segments) : ''
  const valid = !!selection && !error
  return <form onSubmit={event => {
    event.preventDefault()
    if (valid) add(selection)
  }}>
    <div className="bounds">
      <Bounds selection={selection} select={select} />
      <button disabled={!valid}>添加区间</button>
    </div>
    <div aria-live="polite">
      <SelectionHint text={source.text} selection={selection} error={error} />
    </div>
  </form>
}

function SelectionHint({ text, selection, error }: { text: string; selection: Span | null; error: string }) {
  if (!selection) return <small>拖选原文或输入位置（从 0 开始）</small>
  if (error) return <div role="alert">{error}</div>
  return <>
    <div className="selection-preview">{text.slice(selection.start, selection.end)}</div>
    {touchesCluster(text, selection) && <small>边界可能位于组合字符内部，请核对选区。</small>}
  </>
}

type RevisionProps = Context & {
  index: number
  revision: Revision
  change: (value: Revision) => void
  apply: (value: Revision) => void
  cancel: () => void
}

const labels = { resize: '修改边界', split: '拆分', merge: '合并' }

export function RevisionForm(props: RevisionProps) {
  const { source, segments, index, revision, apply, cancel } = props
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    form.current?.scrollIntoView({ block: 'nearest' })
    form.current?.querySelector('input')?.focus({ preventScroll: true })
  }, [revision.kind, index])

  const error = revisionError(source, segments, index, revision)
  const unchanged = revision.kind === 'resize' && sameBounds(segments[index], revision.span)
  return <form className="revision" ref={form} onSubmit={event => {
    event.preventDefault()
    if (!error && !unchanged) apply(revision)
  }}>
    <strong>{labels[revision.kind]} · 区间 {index + 1}</strong>
    <RevisionFields {...props} error={error} />
    <div className="actions">
      <button disabled={!!error || unchanged}>确认{labels[revision.kind]}</button>
      <button type="button" className="quiet" onClick={cancel}>取消</button>
    </div>
  </form>
}

function sameBounds(a: Span, b: Span) {
  return a.start === b.start && a.end === b.end
}

type FieldsProps = RevisionProps & { error: string }

function RevisionFields(props: FieldsProps) {
  const { source, segments, index, revision, error, change } = props
  if (revision.kind === 'split') return <Split {...props} at={revision.at} />
  if (revision.kind === 'merge') return <>
    <small>合并区间 {index + 1} 和 {index + 2}，保留原文中的空格与换行。</small>
    <SelectionHint text={source.text} error={error}
      selection={{ start: segments[index].start, end: segments[index + 1]?.end }} />
  </>
  return <>
    <div className="pair">
      <Bounds selection={revision.span} select={span => change({ kind: 'resize', span })} />
    </div>
    <SelectionHint text={source.text} selection={revision.span} error={error} />
  </>
}

function Split({ source, segments, index, at, change, error }: FieldsProps & { at: number }) {
  const item = segments[index]
  const hints = useMemo(() => commaHints(source, item), [source, item])
  const split = (value: number) => change({ kind: 'split', at: value })
  return <>
    <small>选中前半段或输入后半段的起点。逗号处请判断是否需要拆分，过渡语应跟随后文。</small>
    <label>拆分位置<input type="number" value={fieldValue(at)}
      onChange={event => split(event.target.valueAsNumber)} /></label>
    {!!hints.length && <CommaHints key={item.id} hints={hints} split={split} />}
    <SplitPreview source={source} item={item} at={at} error={error} />
  </>
}

// 极长句段也只渲染当前页的快捷按钮，仍可直接输入任意合法位置。
function CommaHints({ hints, split }: { hints: number[]; split: (position: number) => void }) {
  const [start, setStart] = useState(0)
  const size = 8
  return <div className="actions comma-hints">
    {start > 0 && <button type="button" onClick={() => setStart(start - size)}>上一组</button>}
    {hints.slice(start, start + size).map(position => <button type="button" className="quiet" key={position}
      onClick={() => split(position)}>逗号后 · {position}</button>)}
    {start + size < hints.length && <button type="button" onClick={() => setStart(start + size)}>下一组</button>}
  </div>
}

function SplitPreview({ source, item, at, error }: { source: Source; item: Span; at: number; error: string }) {
  if (Number.isNaN(at)) return null
  if (error) return <div role="alert">{error}</div>
  const { text } = source
  const advice = splitAdvice(source, item, at)
  return <div className="split-preview" aria-live="polite">
    <div className="selection-preview"><small>前段 [{item.start}, {at})</small>{text.slice(item.start, at)}</div>
    <div className="selection-preview"><small>后段 [{at}, {item.end})</small>{text.slice(at, item.end)}</div>
    {advice && <small>{advice}</small>}
    {touchesCluster(text, { start: at, end: at }) && <small>拆分点可能位于组合字符内部，请核对。</small>}
  </div>
}
