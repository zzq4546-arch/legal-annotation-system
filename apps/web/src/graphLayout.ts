import { choices, type Graph, type Choice } from './relations.ts'
import type { DraftContent } from './projectApi'

export type Point = { x: number; y: number }
type Layout = DraftContent['layout']
export type Vertex = Point & { id: string; label: string; type: string; unit: string; external: boolean }
export type Wire = { from: string; to: string; arrow: boolean; attack: boolean }
type Group = { id: string; args: string[] }

export function displayOrder(graph: Graph, layout: Layout) {
  const ids = graph.spans.filter(s => s.kind === 'proposition').map(s => s.id)
  return Array.isArray(layout.order) ? layout.order as string[] : ids
}

export function move(layout: Layout, id: string, point: Point) {
  const positions = layout.positions as Record<string, Point>
  return { ...layout, positions: { ...positions, [id]: point } }
}

export function isolated(graph: Graph) {
  const seen = new Set(graph.relations.flatMap(r => r.args))
  return graph.spans.filter(s => s.kind === 'proposition' && !seen.has(s.id))
}

export function needsNote(graph: Graph) {
  return !graph.relations.length || isolated(graph).length > 0
}

// 图中把同一组折成一框，原图里的每个命题 UUID 仍保留。组合无向，匹配有方向。
function connections(graph: Graph, groups: Group[]) {
  const owner = new Map(groups.flatMap(g => g.args.map(id => [id, g.id] as const)))
  const wires: Wire[] = []
  const resolve = (id: string) => owner.get(id) ?? id
  for (const r of graph.relations.filter(r => r.type !== 'I')) {
    const inputs = r.type === 'J' ? r.args : r.args.slice(0, 1)
    for (const id of inputs) wires.push({ from: resolve(id), to: r.id, arrow: false, attack: false })
    if (r.type !== 'J') wires.push({ from: r.id, to: resolve(r.args[1]), arrow: true, attack: r.type === 'A' })
  }
  return { owner, wires }
}

// 在语义方向上分层。相互支持形成的推理环仍有位置，不递归展开。
function ranks(ids: string[], wires: Wire[]) {
  const edges = new Map(ids.map(id => [id, [] as string[]]))
  const degree = new Map(ids.map(id => [id, 0]))
  const levels = new Map(ids.map(id => [id, 0]))
  for (const w of wires) {
    edges.get(w.from)!.push(w.to)
    degree.set(w.to, degree.get(w.to)! + 1)
  }
  const queue = ids.filter(id => !degree.get(id))
  for (const id of queue) {
    for (const to of edges.get(id)!) {
      const count = degree.get(to)! - 1
      degree.set(to, count)
      levels.set(to, Math.max(levels.get(to)!, levels.get(id)! + 1))
      if (!count) queue.push(to)
    }
  }
  // 分支汇入组合时，短链尽量靠近汇合点，避免长线穿过中间命题。
  align(queue, edges, levels)
  return { levels, edges, cycle: queue.length < ids.length }
}

type Edges = Map<string,string[]>

function align(queue: string[], edges: Edges, levels: Map<string,number>) {
  if (queue.length !== levels.size) return
  for (const id of queue.reverse()) {
    const targets = edges.get(id)!
    if (targets.length) levels.set(id, Math.min(...targets.map(t => levels.get(t)!)) - 1)
    targets.sort((a,b) => edges.get(b)!.length - edges.get(a)!.length)
  }
}

// 主链优先占同一行，支链放在后续空行。迭代遍历也适用于很长的支持链和推理回路。
function lanes(ids: string[], edges: Edges, levels: Map<string,number>, offset: number) {
  const rows = new Map<string,number>()
  const available = new Map(ids.map(id => [levels.get(id)!, 0]))
  const starts = [...ids].sort((a,b) => levels.get(a)! - levels.get(b)!)
  for (const root of starts) {
    const stack = [{ id: root, row: offset }]
    while (stack.length) {
      const { id, row } = stack.pop()!
      if (rows.has(id)) continue
      const col = levels.get(id)!
      const current = Math.max(row, available.get(col)!)
      rows.set(id, current)
      available.set(col, current + 1)
      const targets = edges.get(id)!
      for (let i = targets.length - 1; i >= 0; i--) stack.push({ id: targets[i], row: current+i })
    }
  }
  return rows
}

function groupRows(items: Choice[], edges: Edges, levels: Map<string,number>) {
  const units = new Map<string, string[]>()
  const local: Edges = new Map()
  const owner = new Map(items.map(x => [x.id,x.unit]))
  for (const x of items) {
    if (!units.has(x.unit!)) units.set(x.unit!, [])
    units.get(x.unit!)!.push(x.id)
    local.set(x.id, edges.get(x.id)!.filter(id => owner.get(id) === x.unit))
  }
  let offset = 0
  const rows = new Map<string,number>()
  for (const ids of units.values()) {
    const group = lanes(ids, local, levels, offset)
    group.forEach((row,id) => rows.set(id,row))
    offset = Math.max(...group.values()) + 1
  }
  return rows
}

function coordinates(items: Choice[], wires: Wire[], layout: Layout) {
  const ids = items.map(item => item.id)
  const { levels, edges, cycle } = ranks(ids, wires)
  const rows = groupRows(items, edges, levels)
  const positions = layout.positions as Record<string, Point> | undefined
  const result = new Map<string, Point>()
  for (const id of ids) {
    const col = levels.get(id)!
    const row = rows.get(id)!
    result.set(id, positions?.[id] ?? { x: 76 + 138 * col, y: 56 + 98 * row })
  }
  return { result, cycle }
}

function labelMap(graph: Graph, layout: Layout, groups: Group[]) {
  const names = new Map(displayOrder(graph, layout).map((id,i) => [id, 'P' + (i+1)]))
  for (const g of groups) names.set(g.id, g.args.map(id => names.get(id)).join('/'))
  return names
}

function visible(wires: Wire[], local: Set<string>) {
  return wires.filter(w => local.has(w.from) || local.has(w.to))
}

export function diagram(graph: Graph, layout: Layout, unit: string) {
  const index = choices(graph)
  const groups = graph.relations.filter(r => r.type === 'I')
  const names = labelMap(graph, layout, groups)
  const { owner, wires } = connections(graph, groups)
  const items = [...index.values()].filter(x => !owner.has(x.id))
  const local = new Set(items.filter(x => !unit || x.unit === unit).map(x => x.id))
  // 同一组可以跨单元。成员折入一个框后，成员所在单元仍需展示该引用。
  for (const [id,group] of owner) if (index.get(id)!.unit === unit) local.add(group)
  const shown = visible(wires, local)
  const ids = new Set([...local, ...shown.flatMap(w => [w.from, w.to])])
  const { result, cycle } = coordinates(items, wires, layout)
  const nodes = items.filter(x => ids.has(x.id)).map(item => ({
    ...result.get(item.id)!, id: item.id, label: names.get(item.id) ?? item.name, type: item.type,
    unit: item.unit!, external: Boolean(unit && item.unit !== unit),
  }))
  return { nodes, wires: shown, cycle, owner }
}

// 直线及箭头位于两端图元之间。为框、文字和箭头留边，坐标从零开始或远离原点时都不依赖滚动位置。
export function figureBounds(nodes: Point[]) {
  if (!nodes.length) return null
  const xs = nodes.map(n => n.x)
  const ys = nodes.map(n => n.y)
  const x = Math.floor(Math.min(...xs)) - 70
  const y = Math.floor(Math.min(...ys)) - 54
  const width = Math.ceil(Math.max(...xs)) + 70 - x
  const height = Math.ceil(Math.max(...ys)) + 54 - y
  return { width, height, viewBox: [x,y,width,height].join(' ') }
}

// 普通图按两倍分辨率绘制，大图按长边和总像素共同限幅，始终保留完整 viewBox。
export function rasterSize(width: number, height: number) {
  const scale = Math.min(2,8192 / Math.max(width,height),Math.sqrt(16000000 / (width*height)))
  return { width: Math.ceil(width*scale), height: Math.ceil(height*scale) }
}
