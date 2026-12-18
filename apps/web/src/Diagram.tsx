import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Icon } from './Studio'
import { diagram, displayOrder, isolated, move, needsNote, type Point, type Vertex, type Wire } from './graphLayout'
import { choices, expression, relationError, relationWarnings } from './relations'
import type { Source } from './segments'
import type { DraftContent, RelationType } from './projectApi'

type Props = { source: Source; value: DraftContent; change?: (value: DraftContent) => void }
type View = ReturnType<typeof diagram>
type Gesture = { id: string; start: Point; position: Point; link: boolean }
const keys: Record<string, Point> = {
  ArrowLeft: { x: -10, y: 0 }, ArrowRight: { x: 10, y: 0 }, ArrowUp: { x: 0, y: -10 }, ArrowDown: { x: 0, y: 10 },
}

function shift(point: Point, delta: Point) {
  const x = Math.max(64, Math.min(2000000, point.x + delta.x))
  const y = Math.max(40, Math.min(2000000, point.y + delta.y))
  return { x: Math.round(x), y: Math.round(y) }
}

function connection(value: DraftContent, from: string, to: string, type: RelationType) {
  const index = choices(value.graph)
  const unit = index.get(from)!.unit!
  const edge = { id: crypto.randomUUID(), unit_id: unit, type, args: [from, to] }
  const error = relationError(value.graph, edge, index)
  return { error, edge }
}

function Fullscreen({panel,warn}:{panel:React.RefObject<HTMLElement|null>;warn:(text:string)=>void}) {
  const [full, expand] = useState(false)
  useEffect(()=>{
    const sync = () => expand(document.fullscreenElement===panel.current)
    document.addEventListener('fullscreenchange',sync)
    return ()=>document.removeEventListener('fullscreenchange',sync)
  },[panel])
  if (typeof document==='undefined' || !document.fullscreenEnabled) return null
  async function toggle() {
    try {
      if (full) await document.exitFullscreen()
      else await panel.current?.requestFullscreen()
    } catch { warn('暂时无法切换全屏，请使用图示缩放。') }
  }
  return <button type="button" className="quiet enlarge" onClick={toggle}>
    <Icon name="全屏" size={16}/>{full?'退出全屏':'全屏'}
  </button>
}

export function Diagram({ source, value, change }: Props) {
  const { graph, layout } = value
  const [unit, select] = useState('')
  const [active, focus] = useState('')
  const [type, choose] = useState<RelationType>('S')
  const [error, warn] = useState('')
  const [zoom, scale] = useState(0)
  const panel = useRef<HTMLElement>(null)
  const view = useMemo(() => diagram(graph, layout, unit), [graph, layout, unit])
  const warnings = useMemo(() => relationWarnings(graph),[graph])

  function link(from: string, to: string) {
    const { edge, error } = connection(value, from, to, type)
    warn(error)
    if (error) return
    change?.({ layout, graph: { ...graph, relations: [...graph.relations, edge] } })
  }

  function place(id: string, point: Point) {
    change?.({ graph, layout: move(layout, id, point) })
  }

  return <section className="diagram" ref={panel}>
    <div className="line">
      <h2>论证图</h2>
      <small>{graph.spans.filter(s => s.kind === 'proposition').length} 命题 · {graph.relations.length} 关系 · {graph.units.length} 单元</small>
    </div>
    <div className="actions">
      <select aria-label="显示单元" value={unit} onChange={e => select(e.target.value)}>
        <option value="">全部单元</option>
        {graph.units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>
      <select aria-label="图示缩放" value={zoom} onChange={e => scale(Number(e.target.value))}>
        <option value="0">适应宽度</option>
        {[0.5,0.75,1,1.25,1.5].map(z => <option key={z} value={z}>{z * 100}%</option>)}
      </select>
      {change && <select aria-label="拖线类型" value={type} onChange={e => choose(e.target.value as RelationType)}>
        <option value="S">拖线 · 支持</option><option value="A">拖线 · 反对</option><option value="M">拖线 · 匹配</option>
      </select>}
      <Fullscreen panel={panel} warn={warn}/>
    </div>
    <details className="legend"><summary>图例</summary>
      <small>● 支持　○ 反对　⊕ 组合或匹配　斜杠表示同一　虚线框为跨单元引用</small>
      {change && <small>点图元查看原文或表达式。拖动图元或用方向键移动，拖右侧圆点到目标建立关系。</small>}
    </details>
    <Canvas view={view} active={active} select={focus} zoom={zoom} editable={!!change} place={place} link={link} />
    {error && <small role="alert">{error}</small>}
    <Selection active={active} source={source} value={value} change={change} />
    {warnings.map(text => <small key={text} role="status">{text}</small>)}
    <Notes value={value} change={change} cycle={view.cycle} />
  </section>
}

type CanvasProps = {
  view: View; active: string; select: (id: string) => void; zoom: number; editable: boolean
  place: (id: string, point: Point) => void; link: (from: string, to: string) => void
}

function dimensions(width: number, height: number, zoom: number) {
  if (zoom) return { width: width * zoom, height: height * zoom }
  return { width: '100%', style: { maxWidth: width, height: 'auto' } }
}

function point(e: PointerEvent<SVGSVGElement>) {
  const matrix = e.currentTarget.getScreenCTM()!.inverse()
  return new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix)
}

function Canvas({ view, active, select, zoom, editable, place, link }: CanvasProps) {
  const drag = useRef<Gesture | null>(null)
  const [preview, show] = useState<Point>()
  const index = new Map(view.nodes.map(n => [n.id, n]))
  const width = Math.max(340, ...view.nodes.map(n => n.x + 100))
  const height = Math.max(150, ...view.nodes.map(n => n.y + 70))

  function start(e: PointerEvent<SVGSVGElement>) {
    const id = (e.target as Element).closest('[data-node]')?.getAttribute('data-node')
    if (!id) return
    select(id)
    if (!editable) return
    const {x,y} = index.get(id)!
    drag.current = { id, start: point(e), position: {x,y}, link: (e.target as Element).hasAttribute('data-handle') }
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  function update(e: PointerEvent<SVGSVGElement>) {
    const g = drag.current
    if (!g) return
    const next = point(e)
    const delta = { x: next.x - g.start.x, y: next.y - g.start.y }
    show(g.link ? next : shift(g.position,delta))
  }

  function end(e: PointerEvent<SVGSVGElement>) {
    const g = drag.current
    drag.current = null
    show(undefined)
    if (!g) return
    if (g.link) {
      const id = document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-node]')?.getAttribute('data-node')
      if (id) link(g.id,id)
    } else if (preview) place(g.id,preview)
  }

  const gesture = drag.current
  if (gesture && !gesture.link && preview) index.set(gesture.id, { ...index.get(gesture.id)!, ...preview })
  return <div className="diagram-scroll">
    <svg {...dimensions(width, height, zoom)} viewBox={'0 0 ' + width + ' ' + height}
      aria-label="法律论证结构" onPointerDown={start} onPointerMove={update} onPointerUp={end}
      onPointerCancel={() => { drag.current = null; show(undefined) }}>
      <Edges wires={view.wires} index={index} active={active}/>
      {[...index.values()].map(n => <Node key={n.id} node={n} active={active === n.id} select={select}
        editable={editable} place={place} />)}
      <Connector gesture={gesture} preview={preview} />
    </svg>
  </div>
}

function Connector({ gesture, preview }: { gesture: Gesture | null; preview?: Point }) {
  if (!gesture?.link || !preview) return null
  return <line className="connector" x1={gesture.position.x} y1={gesture.position.y} x2={preview.x} y2={preview.y}
    pointerEvents="none" stroke="#b6482b" strokeWidth="2" strokeDasharray="5 3" />
}

export function Edges({ wires, index, active }: { wires: Wire[]; index: Map<string, Vertex>; active?: string }) {
  const marker = useId()
  return <>
    <defs><marker id={marker} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
      <path d="M0 0 L7 3.5 L0 7 Z" fill="#436585" />
    </marker></defs>
    {wires.map((w,i) => <Edge key={i} wire={w} index={index} marker={marker} active={active}/>)}
  </>
}

function Edge({ wire, index, marker, active }: { wire: Wire; index: Map<string, Vertex>; marker: string; active?: string }) {
  const a = index.get(wire.from)!
  const b = index.get(wire.to)!
  const dx = b.x - a.x
  const dy = b.y - a.y
  const extent = isBox(b) ? Math.max(Math.abs(dx) / 46, Math.abs(dy) / 24) : Math.hypot(dx,dy) / 18
  const trim = 1 / Math.max(1, extent)
  const related = isRelated(wire, active)
  return <line x1={a.x} y1={a.y} x2={b.x - dx*trim} y2={b.y - dy*trim}
    data-attack={!!wire.attack} data-related={related}
    stroke={wire.attack ? '#bd493e' : '#62829e'} strokeWidth="1.9" markerEnd={wire.arrow ? 'url(#' + marker + ')' : undefined} />
}

function isRelated(wire: Wire, active?: string) {
  return !!active && (wire.from === active || wire.to === active)
}

const isBox = (node: Vertex) => node.label.startsWith('P')
type NodeProps = Pick<CanvasProps, 'editable' | 'place' | 'select'> & { node: Vertex; active: boolean }

function Node({ node, active, editable, place, select }: NodeProps) {
  const { id, label, x, y } = node
  const box = isBox(node)
  return <g data-node={id} data-active={active} data-ref={node.external} tabIndex={0} role="button"
    aria-label={'图元 ' + label} transform={'translate(' + x + ' ' + y + ')'} onFocus={() => select(id)}
    onKeyDown={e => {
      if (e.key === 'Enter') select(id)
      if (editable && keys[e.key]) {
        e.preventDefault()
        place(id, shift(node,keys[e.key]))
      }
    }}>
    <Glyph node={node} />
    {editable && <circle data-handle="" cx={box ? 46 : 18} cy="0" r="5" fill="#be4829" />}
  </g>
}

// 图元外观使用 SVG 属性。编辑器仅额外提供选中态和手柄，独立图片无需加载页面样式。
export function Glyph({ node }: { node: Vertex }) {
  const { label, type, external } = node
  const stroke = { stroke: '#275777', strokeWidth: 1.7, strokeDasharray: external ? '4 3' : undefined }
  return <g fontFamily="system-ui, sans-serif" fontWeight="600" fontSize="14" textAnchor="middle" fill="#133d5c">
    <title>{label} · {type}</title>
    {isBox(node) ? <>
      <rect {...stroke} x="-46" y="-24" rx="9" width="92" height="48" fill="#e8f4fc" />
      <text y="-2">{label.length > 11 ? label.slice(0,9) + '…' : label}</text>
      <text fontSize="11" y="15">{type}</text>
    </> : <SymbolNode label={label} type={type} stroke={stroke} />}
  </g>
}

function SymbolNode({ label,type,stroke }: Pick<Vertex,'label' | 'type'> & { stroke: React.SVGProps<SVGCircleElement> }) {
  const join = type === 'J' || type === 'M'
  return <>
    <circle {...stroke} r="17" data-support={type === 'S'} fill={type === 'S' ? '#245477' : '#fff'} />
    {join && <text y="5">+</text>}
    <text y="34" fontSize="11" paintOrder="stroke" stroke="#f8fbfe" strokeWidth="5"
      strokeLinejoin="round">{label} · {type}</text>
  </>
}

function Selection({ source, value, change, active }: Props & { active: string }) {
  const { graph, layout } = value
  const span = graph.spans.find(s => s.id === active)
  const index = choices(graph)
  if (!active || !index.has(active)) return null
  if (!span) return <strong>原文编号 · {expression(active,index)}</strong>
  const order = displayOrder(graph, layout)
  const current = order.indexOf(active)
  function swap(i: number) {
    const next = [...order]
    next[current] = order[i]
    next[i] = active
    change?.({ graph, layout: { ...layout, order: next } })
  }
  return <div className="actions">
    <strong>原文 {index.get(active)!.name} · [{span.start}, {span.end}) {source.text.slice(span.start,span.end)}</strong>
    {change && <label>图中显示编号<select value={current} onChange={e => swap(Number(e.target.value))}>
      {order.map((id,i) => <option key={id} value={i}>P{i+1}</option>)}
    </select></label>}
  </div>
}

function Notes({ value, change, cycle }: Pick<Props,'value' | 'change'> & { cycle: boolean }) {
  const { graph, layout } = value
  const note = String(layout.review_note ?? '')
  const missing = isolated(graph)
  return <>
    {cycle && <small>存在推理回路，请检查论证方向。</small>}
    {needsNote(graph) && <small>无关系或存在孤立命题（{missing.length} 个），提交前需说明原因。</small>}
    {change ? <label>图示复核说明<textarea maxLength={2000} value={note} onChange={e =>
      change({ graph, layout: { ...layout, review_note: e.target.value } })} /></label> : <small>{note}</small>}
  </>
}
