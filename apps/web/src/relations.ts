import type { DraftContent, Relation, RelationType } from './projectApi'
import { numbers } from './labels.ts'

export type Graph = DraftContent['graph']
export const relationNames = { S: '支持', A: '反对', J: '组合', M: '匹配', I: '同一' }
export type Choice = { id: string; name: string; type: string; unit: string | null; args: string[] }

// 所有菜单和图形都通过 UUID 连接，删除后的 R 编号可变。
export function choices(graph: Graph) {
  const names = numbers(graph.spans)
  const items = new Map<string, Choice>()
  graph.spans.forEach((s,i) => {
    if (s.kind === 'proposition') items.set(s.id, { id: s.id, name: names[i], type: s.label!, unit: s.unit_id, args: [] })
  })
  graph.relations.forEach((r,i) => items.set(r.id, {
    id: r.id, name: 'R' + (i + 1), type: r.type, unit: r.unit_id, args: r.args,
  }))
  return items
}

export const multiple = (type: RelationType) => type === 'J' || type === 'I'
const proposition = (item: Choice) => item.args.length === 0
type Index = ReturnType<typeof choices>

function individual(item: Choice) {
  return proposition(item) && item.type.startsWith('S')
}

function matchSource(item: Choice, index: Index) {
  if (item.type === 'J') return item.args.every(id => individual(index.get(id)!))
  return proposition(item) && item.type.startsWith('S')
}

function permitted(type: RelationType, args: Choice[], index: Index) {
  const [one, two] = args
  if (type === 'I') return args.every(proposition)
  if (type === 'J') return args.every(a => proposition(a) || a.type === 'M')
  if (type === 'M') return matchSource(one, index) && two.type.startsWith('G')
  return directed(type, one, two)
}

function attack(one: Choice, two: Choice) {
  return proposition(one) && (proposition(two) || two.type === 'S')
}

function directed(type: RelationType, one: Choice, two: Choice) {
  if (type === 'A') return attack(one, two)
  return proposition(two) && (proposition(one) || ['J','M'].includes(one.type))
}

export function relationKey(item: Pick<Relation, 'type' | 'args'>) {
  const ids = multiple(item.type) ? [...item.args].sort() : item.args
  return item.type + ':' + ids.join(',')
}

function identityError(graph: Graph, edge: Relation) {
  const groups = graph.relations.filter(r => r.type === 'I')
  const others = graph.relations.filter(r => r.type !== 'I')
  if (edge.type === 'I') groups.push(edge)
  else others.push(edge)
  const all = groups.flatMap(r => r.args)
  if (new Set(all).size !== all.length) return '同一组有重复成员，请合并为一组。'
  const order = new Map(graph.spans.map(s => [s.id, s.start]))
  const hidden = new Set(groups.flatMap(r => [...r.args].sort((a,b) => order.get(a)! - order.get(b)!).slice(0,-1)))
  if (others.some(r => r.args.some(id => hidden.has(id)))) return '同一组请使用原文中序号最大的命题。'
  return ''
}

export function relationError(graph: Graph, edge: Relation, index = choices(graph)) {
  if (!edge.unit_id) return '请选择所属单元。'
  if (edge.args.some(id => !index.has(id))) return '请选择完整的参数，非命题不能参与关系。'
  if (new Set(edge.args).size !== edge.args.length) return '参数不能重复。'
  if (graph.relations.some(row => relationKey(row) === relationKey(edge))) return '关系重复。'
  return typeError(graph, edge, index)
}

function typeError(graph: Graph, edge: Relation, index: Index) {
  const args = edge.args.map(id => index.get(id)!)
  if (!permitted(edge.type, args, index)) return '参数类型或方向不符合规则，请核对提示。'
  return identityError(graph, edge)
}

// A 指向支持节点时没有可直接比较的命题标签。GM、SM 的细分沿用各自基础类型。
export function relationWarnings(graph: Graph) {
  const bases = new Map(graph.spans.map(s => [s.id,s.label?.split('-')[0]]))
  const warnings: string[] = []
  graph.relations.forEach((edge,i) => {
    if (edge.type!=='A' && edge.type!=='I') return
    const types = new Set(edge.args.map(id => bases.get(id)).filter(Boolean))
    if (types.size>1) warnings.push('R'+(i+1)+' · 跨类型'+relationNames[edge.type]+'（'+[...types].join(' / ')+'），请人工复核。')
  })
  return warnings
}

export function dependency(graph: Graph, id: string) {
  const index = graph.relations.findIndex(r => r.args.includes(id))
  return index < 0 ? '' : '仍被 R' + (index + 1) + ' 引用，请先删除引用关系。'
}

// 只从已存在对象建立新关系，展开深度和总代价由服务端再次检查。
export function expression(id: string, index: Index, depth = 0, budget = { nodes: 100000 }): string {
  const item = index.get(id)
  if (!item || depth > 32 || --budget.nodes < 0) return '…'
  if (proposition(item)) return item.name
  return item.type + '(' + item.args.map(arg => expression(arg, index, depth + 1, budget)).join(',') + ')'
}
