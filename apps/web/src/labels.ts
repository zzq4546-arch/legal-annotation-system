import type { DraftContent } from './projectApi'
import type { Segment } from './segments'

export const non: Record<string, string> = {
  IS: '争议焦点', AS: '态度声明', SS: '总结性陈述', JG: '判决依据', JD: '判决结果', 'Non-O': '其他非论证成分',
}
export const prop: Record<string, string> = {
  SF: '个别事实', GF: '一般事实', SM: '个别规范', 'SM-C': '合同及合同解释', GM: '一般规范（待细分）',
  'GM-L': '法律条文', 'GM-I': '法律解释', 'GM-U': '习惯与行业惯例', 'GM-M': '道德与价值观念', 'GM-O': '其他规范',
}

// 编号仅用于展示。同一区间在两份独立稿中可以有不同性质，复核始终按 UUID 对齐。
export function numbers(spans: Segment[]) {
  let p = 0
  let n = 0
  return spans.map((s, i) => {
    if (s.kind === 'proposition') return 'P' + ++p
    if (s.kind === 'non_proposition') return 'N' + ++n
    return '区间 ' + (i + 1)
  })
}

export function assign(value: DraftContent, index: number, code: string): DraftContent {
  const { graph } = value
  const units = [...graph.units]
  const spans = [...graph.spans]
  const s = spans[index]
  if (!code) spans[index] = { ...s, kind: 'pending', label: null, unit_id: null }
  else if (Object.hasOwn(non, code)) spans[index] = { ...s, kind: 'non_proposition', label: code, unit_id: null }
  else {
    if (!units.length) units.push({ id: crypto.randomUUID(), name: 'A1' })
    spans[index] = { ...s, kind: 'proposition', label: code, unit_id: s.unit_id ?? units[0].id }
  }
  return { ...value, graph: { ...graph, units, spans } }
}

export const incomplete = (s: Segment) => !s.label || s.label === 'GM'

export function compareLabels(left: Segment[], right: Segment[]) {
  const byId = new Map(right.map(s => [s.id, s]))
  const matched = left.map(s => byId.get(s.id))
  const exact = left.filter((s, i) => s.label === matched[i]?.label).length
  const basic = left.filter((s, i) => s.label?.split('-')[0] === matched[i]?.label?.split('-')[0]).length
  const kind = left.filter((s, i) => s.kind !== matched[i]?.kind).length
  return { matched, exact, basic, kind }
}
