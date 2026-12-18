import type { Span } from './segments'

export type Hint = Span & { marker: string; bounded: boolean }

// 仅提供候选。一次扫描配对起始语和后续结束语，保留原文中的空格与 UTF-16 位置。
const markers = /[【\[]?(本院认为|本庭认为|裁判理由|判决如下|裁定如下|判决主文|裁判结果|相关法条|关联索引|裁判要旨|裁判要点|案例注解|法官后语|入库编号|关键词|基本案情|相关索引)[】\]]?/gu
const beginnings = new Set(['本院认为','本庭认为','裁判理由'])

export function reasoningHints(text: string): Hint[] {
  const hints: Hint[] = []
  let open = 0
  for (const match of text.matchAll(markers)) {
    const marker = match[1]
    if (beginnings.has(marker)) {
      if (hints.length < 20) hints.push({ start: match.index, end: text.length, marker, bounded: false })
    } else {
      const end = beforeMarker(text, match.index)
      for (; open < hints.length; open++) {
        hints[open].end = end
        hints[open].bounded = true
      }
    }
  }
  return hints
}

function beforeMarker(text: string, position: number) {
  while (position > 0 && /\s/u.test(text[position - 1])) position--
  return position
}

export function excerpt(text: string, { start, end }: Span) {
  if (![start, end].every(Number.isInteger)) return ''
  if (start < 0 || start >= end || end > text.length) return ''
  return text.slice(start, end)
}
