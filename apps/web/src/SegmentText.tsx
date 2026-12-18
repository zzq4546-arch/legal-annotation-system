import { Fragment, useEffect, useRef } from 'react'
import type { Source, Span } from './segments'

type Highlight = Span & { id: string; suggested?: boolean; excluded?: boolean }

type Props = {
  source: Source
  segments: Highlight[]
  active: string
  select?: (span: Span | null) => void
  locate: (id: string) => void
}

// 一个选区可以跨过多个高亮节点。只数正文开头到选区起点的文字，不数 HTML 标签。
function readRange(root: HTMLElement, range: Range): Span | null {
  if (range.collapsed || !root.contains(range.commonAncestorContainer)) return null
  const prefix = document.createRange()
  prefix.selectNodeContents(root)
  prefix.setEnd(range.startContainer, range.startOffset)
  const start = prefix.toString().length
  return { start, end: start + range.toString().length }
}

export function SegmentText({ source, segments, active, select, locate }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const { text, reasoning_span: bounds } = source

  useEffect(() => {
    if (!select) return
    function changed() {
      const selection = window.getSelection()
      if (!selection?.rangeCount || !root.current) return
      const range = selection.getRangeAt(0)
      if (range.intersectsNode(root.current)) select?.(readRange(root.current, range))
    }
    document.addEventListener('selectionchange', changed)
    return () => document.removeEventListener('selectionchange', changed)
  }, [select])

  useEffect(() => {
    root.current?.querySelector('mark')?.scrollIntoView({ block: 'nearest' })
  }, [])

  // 所有装饰都用 CSS。这里任何额外文本（包括序号）都会改变后续区间的起点。
  return <div ref={root} className="reading segment-text" role="region" tabIndex={0} aria-label="文书原文">
    {text.slice(0, bounds.start)}<mark>
      {segments.map((item, index) => <Fragment key={item.id}>
        {text.slice(segments[index - 1]?.end ?? bounds.start, item.start)}
        <span id={'segment-' + item.id} className={highlight(item, active)}
          title={item.suggested ? '定位初切建议' : '区间 [' + item.start + ', ' + item.end + ')'}
          onClick={() => { if (window.getSelection()?.isCollapsed) locate(item.id) }}>
          {text.slice(item.start, item.end)}
        </span>
      </Fragment>)}
      {text.slice(segments.at(-1)?.end ?? bounds.start, bounds.end)}
    </mark>{text.slice(bounds.end)}
  </div>
}

function highlight(item: Highlight, active: string) {
  if (item.excluded) return active === item.id ? 'excluded-segment selected-segment' : 'excluded-segment'
  if (active === item.id) return 'selected-segment'
  return item.suggested ? 'suggested-segment' : 'saved-segment'
}
