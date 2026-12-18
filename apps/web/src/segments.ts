export type Span = { start: number; end: number }
export type Segment = Span & { id: string; kind: 'pending' | 'proposition' | 'non_proposition'; label: string | null; unit_id: string | null }
export type Source = { text: string; reasoning_span: Span }
export const segmentLimit = 10000
const limitError = '已达到每份文书的 10000 个区间上限。'

// UTF-16 用两个代码单元表示部分汉字和表情。两个单元之间不能作为切分点。
function splitsPair(text: string, position: number) {
  const left = text.charCodeAt(position - 1)
  const right = text.charCodeAt(position)
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff
}

function inRange({ start, end }: Span, bounds: Span) {
  return start >= bounds.start && end <= bounds.end
}

function boundsError({ text, reasoning_span }: Source, span: Span) {
  const { start, end } = span
  if (![start, end].every(Number.isInteger)) return '起点和终点都要填整数。'
  if (start >= end) return '起点必须小于终点。'
  if (!inRange(span, reasoning_span)) return '只能在高亮的说理范围内划框。'
  if ([start, end].some(position => splitsPair(text, position))) return '边界切断了一个字符，请选中完整的字或表情。'
  return ''
}

// 与 DraftEdit.blank 一致。Java 还把 U+001C 至 U+001F 视为空白。
function rangeError(source: Source, span: Span) {
  const problem = boundsError(source, span)
  if (problem) return problem
  if (!/[^\s\u001c-\u001f]/u.test(source.text.slice(span.start, span.end))) return '区间不能只有空白。'
  return ''
}

export function selectionError(source: Source, span: Span, existing: Segment[]) {
  const problem = rangeError(source, span)
  if (problem) return problem
  // 左闭右开。两个区间只在端点相接时可以共存。
  const conflict = existing.findIndex(item => span.start < item.end && item.start < span.end)
  if (conflict >= 0) return '与区间 ' + (conflict + 1) + ' 重叠，请重新选择。'
  if (existing.length >= segmentLimit) return limitError
  return ''
}

// 组合字符可能包含多个完整码点。提示人工核对，保留用户选择的原始边界。
export function touchesCluster(text: string, { start, end }: Span) {
  const clusters = new Intl.Segmenter('zh').segment(text)
  return [start, end].some(pos => pos < text.length && clusters.containing(pos)?.index !== pos)
}

// 只存坐标，展示时回到冻结正文取字。序号由排序决定，后续引用始终用 id。
export function createSegment({ start, end }: Span): Segment {
  return { id: crypto.randomUUID(), start, end, kind: 'pending', label: null, unit_id: null }
}

export function insertSegment(existing: Segment[], added: Segment) {
  return [...existing, added].sort((a, b) => a.start - b.start)
}

// 与服务端提交检查共用相同的空白范围，保留缺口的全文位置。
export function omissions(source: Source, segments: Span[]) {
  const gaps: Span[] = []
  let start = source.reasoning_span.start
  function inspect(end: number) {
    if (/[^\s\u001c-\u001f]/u.test(source.text.slice(start, end))) gaps.push({ start, end })
  }
  for (const item of segments) {
    inspect(item.start)
    start = item.end
  }
  inspect(source.reasoning_span.end)
  return gaps
}

export type Revision =
  | { kind: 'resize'; span: Span }
  | { kind: 'split'; at: number }
  | { kind: 'merge' }

function resizeError(source: Source, items: Segment[], index: number, span: Span) {
  const problem = rangeError(source, span)
  if (problem) return problem
  if (span.start < items[index - 1]?.end) return '起点不能越过上一区间的终点。'
  if (span.end > items[index + 1]?.start) return '终点不能越过下一区间的起点。'
  return ''
}

function splitError(source: Source, items: Segment[], item: Segment, at: number) {
  if (items.length >= segmentLimit) return limitError
  if (!(at > item.start && at < item.end)) return '拆分位置必须在当前区间内部。'
  return rangeError(source, { start: item.start, end: at }) || rangeError(source, { start: at, end: item.end })
}

// 仅合并列表中的相邻两段。跨行时保留原有空白，不把尚未划框的实质文字悄悄纳入。
function mergeError(source: Source, items: Segment[], index: number) {
  const next = items[index + 1]
  if (!next) return '已经是最后一个区间。'
  if (/[^\s\u001c-\u001f]/u.test(source.text.slice(items[index].end, next.start))) return '两段之间有未划框的文字，请先调整边界。'
  return ''
}

export function revisionError(source: Source, items: Segment[], index: number, revision: Revision) {
  const item = items[index]
  if (!item) return '请重新选择区间。'
  if (revision.kind === 'merge') return mergeError(source, items, index)
  if (revision.kind === 'split') return splitError(source, items, item, revision.at)
  return resizeError(source, items, index, revision.span)
}

// 按原文位置保留左段 ID。拆分只给右段新建 ID，未改动的区间保持原对象。
export function revise(source: Source, items: Segment[], index: number, revision: Revision) {
  if (revisionError(source, items, index, revision)) return items
  const item = items[index]
  const result = items.slice()
  if (revision.kind === 'merge') {
    result.splice(index, 2, { ...item, end: items[index + 1].end })
  } else if (revision.kind === 'split') {
    const right = createSegment({ start: revision.at, end: item.end })
    result.splice(index, 1, { ...item, end: revision.at }, right)
  } else {
    result[index] = { ...item, start: revision.span.start, end: revision.span.end }
  }
  return result
}
