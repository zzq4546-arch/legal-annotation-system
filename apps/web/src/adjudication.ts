import type { DraftContent, Relation } from './projectApi'
import { dependency, relationError, relationKey, type Graph } from './relations.ts'
import type { Span } from './segments'

export type Decision = {
  issue_id: string; action: 'ADOPT' | 'EDIT' | 'DISMISS'; reason: string
  source_submission_id?: string; source_object_id?: string
}
export type Issue = { issue_id: string; object_key: string; resolved: boolean; decision: Decision | null }

// 统一底稿的区间 ID 不变，关系和单元另发编号。起稿使用自动布局，主裁另写自己的复核说明。
export function startCandidate(graph: Graph): DraftContent {
  const ids = new Map([...graph.units,...graph.relations].map(x => [x.id,crypto.randomUUID()]))
  const rewrite = (id: string) => ids.get(id) ?? id
  const units = graph.units.map(u => ({ ...u, id: rewrite(u.id) }))
  const spans = graph.spans.map(s => ({ ...s, unit_id: s.unit_id && rewrite(s.unit_id) }))
  const relations = graph.relations.map(r => ({
    ...r, id: rewrite(r.id), unit_id: rewrite(r.unit_id), args: r.args.map(rewrite),
  }))
  return { graph: { ...graph, units, spans, relations }, layout: {} }
}

const interval = (s: Span) => s.start + ':' + s.end

function unitId(source: Graph, target: Graph, id: string) {
  const name = source.units.find(u => u.id === id)!.name
  const matches = target.units.filter(u => u.name === name)
  if (matches.length > 1 || source.units.filter(u => u.name === name).length > 1) {
    throw Error('单元 ' + name + ' 有重名，请手动核对归属。')
  }
  if (matches.length) return matches[0].id
  const unit = { id: crypto.randomUUID(), name }
  target.units.push(unit)
  return unit.id
}

// 标签改变后，引用目标必须仍是命题。只清除因命题集合变化失效的布局。
export function relabel(value: DraftContent, graph: Graph): DraftContent {
  const changed = graph.spans.find((s,i) => s.kind !== value.graph.spans[i].kind)
  if (!changed) return { graph, layout: value.layout }
  const error = dependency(graph,changed.id)
  if (error) throw Error(error)
  const { order, positions, ...layout } = value.layout
  return { graph, layout }
}

function add(target: Graph, link: Relation, root: boolean) {
  const key = relationKey(link)
  const existing = target.relations.find(r => relationKey(r) === key)
  if (existing) {
    if (root) existing.unit_id = link.unit_id
    return existing.id
  }
  const error = relationError(target,link)
  if (error) throw Error(link.type + ' · ' + error)
  target.relations.push(link)
  return link.id
}

// 每次仅解析一份快照。先按原文区间找命题，再从内向外重建引用。任一依赖失败时放弃整份临时图。
export function adopt(value: DraftContent, source: Graph, id: string): DraftContent {
  const target = structuredClone(value.graph)
  const positions = new Map(target.spans.map((s,i) => [interval(s),i]))
  const spans = new Map(source.spans.map(s => [s.id,s]))
  const edges = new Map(source.relations.map(r => [r.id,r]))
  const mapped = new Map<string,string>()

  function position(span: Span) {
    const i = positions.get(interval(span))
    if (i === undefined || positions.size !== target.spans.length) throw Error('无法唯一定位区间 ' + interval(span))
    return i
  }

  function resolve(key: string): string {
    const saved = mapped.get(key)
    if (saved) return saved
    const span = spans.get(key)
    if (span) {
      const s = target.spans[position(span)]
      if (s.kind !== 'proposition') throw Error('区间 ' + interval(s) + ' 不是命题，不能采纳依赖它的关系。')
      return s.id
    }
    const edge = edges.get(key)
    if (!edge) throw Error('缺少来源对象 ' + key)
    const args = edge.args.map(resolve)
    const unit_id = unitId(source,target,edge.unit_id)
    const result = add(target,{ ...edge, args, unit_id, id: crypto.randomUUID() },key === id)
    mapped.set(key,result)
    return result
  }

  const span = spans.get(id)
  if (span) {
    const s = target.spans[position(span)]
    s.kind = span.kind
    s.label = span.label
    s.unit_id = span.unit_id && unitId(source,target,span.unit_id)
    return relabel(value,target)
  }
  resolve(id)
  return { ...value, graph: target }
}
