import type { DraftContent } from './projectApi'
import type { Segment } from './segments'

// 重复的字可能既是前缀又是后缀，只移动两端能确定的区间。映射最终由服务端对发布原文重算。
function common(a: string, b: string, reverse: boolean) {
  let length = 0
  const limit = Math.min(a.length, b.length)
  const at = (text: string) => reverse ? text.length - length - 1 : length
  while (length < limit && a[at(a)] === b[at(b)]) length++
  return safeLength(a, length, reverse)
}

function safeLength(a: string, length: number, reverse: boolean) {
  const cut = reverse ? a.length - length : length
  if (length && /[\uDC00-\uDFFF]/.test(a[cut] ?? '')) length--
  return length
}

function remap(spans: Segment[], before: string, after: string) {
  const head = common(before, after, false)
  const tail = common(before, after, true)
  const size = Math.min(before.length, after.length)
  const left = Math.min(head, size - tail)
  const right = before.length - Math.min(tail, size - head)
  const delta = after.length - before.length
  return spans.flatMap(span => {
    if (span.end <= left) return [span]
    if (span.start < right) return []
    return [{ ...span, start: span.start + delta, end: span.end + delta }]
  })
}

export function replaceText(value: DraftContent, text: string): DraftContent {
  if (value.text === text) return value
  const spans = remap(value.graph.spans, value.text!, text)
  const graph = { ...value.graph, spans, relations: [] }
  return { text, graph, layout: {} }
}
