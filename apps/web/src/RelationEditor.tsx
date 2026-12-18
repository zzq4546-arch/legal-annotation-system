import { useMemo, useState } from 'react'
import type { EditingProps } from './LabelEditor'
import type { Relation, RelationType, Unit } from './projectApi'
import { choices, dependency, expression, multiple, relationError, relationNames, type Graph } from './relations'
import { Diagram } from './Diagram'
import { numbers } from './labels'

function replace<T>(rows: T[], index: number, value: T) {
  const copy = rows.slice()
  copy[index] = value
  return copy
}

type FormProps = { graph: Graph; add: (item: Relation) => void }
type Selector = { units: Unit[]; value: string; label: string; change: (id: string) => void }

function UnitSelect({ units, value, label, change }: Selector) {
  return <select aria-label={label} value={value} onChange={e => change(e.target.value)}>
    {units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
  </select>
}

const hints = {
  S: '命题、组合或匹配 → 命题', A: '命题 → 命题或支持',
  J: '组合至少两个命题或匹配', I: '选择同一内容的多个命题，后续用最后一个命题连接',
  M: '个别事实、个别规范或其组合 → 一般事实或一般规范',
}

function RelationForm({ graph, add }: FormProps) {
  const [type, select] = useState<RelationType>('S')
  const [args, choose] = useState(['', ''])
  const [unit, pick] = useState('')
  const index = useMemo(() => choices(graph), [graph])
  const candidate = { type, args, id: '', unit_id: unit || graph.units[0]?.id }
  const error = relationError(graph, candidate, index)
  return <form onSubmit={e => {
    e.preventDefault()
    if (error) return
    add({ ...candidate, id: crypto.randomUUID() })
    choose(['', ''])
  }}>
    <label>关系类型<select value={type} onChange={e => {
      select(e.target.value as RelationType)
      choose(['', ''])
    }}>
      {Object.entries(relationNames).map(([id,name]) => <option key={id} value={id}>{id} · {name}</option>)}
    </select></label>
    <small>{hints[type]}</small>
    {args.map((id,i) => <select key={i} aria-label={'参数 ' + (i+1)} value={id}
      onChange={e => choose(replace(args, i, e.target.value))}>
      <option value="">选择参数 {i+1}</option>
      {[...index.values()].map(x => <option key={x.id} value={x.id}>{x.name} · {x.type}</option>)}
    </select>)}
    {multiple(type) && <div className="actions">
      <button type="button" disabled={args.length>=128} onClick={() => choose([...args, ''])}>增加参数</button>
      <button type="button" disabled={args.length<=2} onClick={() => choose(args.slice(0,-1))}>减少参数</button>
    </div>}
    <label>所属单元<UnitSelect units={graph.units} value={candidate.unit_id} label="关系所属单元" change={pick} /></label>
    {error && <small>{error}</small>}
    <button disabled={!!error}>添加关系</button>
  </form>
}

export function RelationEditor(props: EditingProps) {
  const { value, change, locked } = props
  const { graph } = value
  function update(part: Partial<Graph>) {
    const next = { ...graph, ...part }
    const layout = cleanPositions(value.layout, next)
    change({ graph: next, layout })
  }
  return <fieldset disabled={locked} className="edit-fields">
    <Diagram {...props} change={locked ? undefined : change} />
    <div className="columns">
      <Elements {...props} />
      <section>
        <h2>建立关系</h2>
        <RelationForm graph={graph} add={edge => update({ relations: [...graph.relations, edge] })} />
        <Links graph={graph} update={update} />
      </section>
    </div>
  </fieldset>
}

function cleanPositions(layout: EditingProps['value']['layout'], graph: Graph) {
  if (!layout.positions) return layout
  const objects = choices(graph)
  const positions = Object.fromEntries(Object.entries(layout.positions).filter(([id]) => objects.has(id)))
  return { ...layout, positions }
}

function Elements({ source, value, change }: EditingProps) {
  const { graph } = value
  const names = numbers(graph.spans)
  const [title, setTitle] = useState('')
  function create() {
    const units = [...graph.units, { name: title.trim(), id: crypto.randomUUID() }]
    change({ ...value, graph: { ...graph, units } })
    setTitle('')
  }
  function assign(i: number, unit_id: string) {
    const spans = replace(graph.spans, i, { ...graph.spans[i], unit_id })
    change({ ...value, graph: { ...graph, spans } })
  }
  return <section>
    <h2>要素 · {graph.units.length} 个单元</h2>
    <div className="actions">
      <label>新单元名称<input value={title} maxLength={80} onChange={e => setTitle(e.target.value)} /></label>
      <button onClick={create} disabled={!title.trim() || graph.units.length>=1000}>新增单元</button>
    </div>
    <div className="segment-list">
      {graph.spans.map((s,i) => <div key={s.id} id={'object-' + s.id} className="row" tabIndex={-1}>
        <strong>{names[i]} · {s.label}</strong>
        <p>{source.text.slice(s.start, s.end)}</p>
        {s.unit_id && <UnitSelect units={graph.units} value={s.unit_id} label={names[i] + ' 所属单元'}
          change={unit => assign(i,unit)} />}
      </div>)}
    </div>
  </section>
}

function Links({ graph, update }: { graph: Graph; update: (part: Partial<Graph>) => void }) {
  const index = choices(graph)
  return <div className="segment-list">
    {graph.relations.map((r,i) => {
      const reason = dependency(graph,r.id)
      return <div key={r.id} id={'object-' + r.id} className="row" tabIndex={-1}>
        <strong>R{i+1} · {expression(r.id,index)}</strong>
        <UnitSelect units={graph.units} value={r.unit_id} label={'R' + (i+1) + ' 所属单元'}
          change={unit_id => update({ relations: replace(graph.relations, i,{ ...r, unit_id }) })} />
        <button className="danger" disabled={!!reason} aria-label={'删除 R' + (i+1)}
          onClick={() => update({ relations: graph.relations.filter(item => item !== r) })}>删除</button>
        {reason && <small>{reason}</small>}
      </div>
    })}
  </div>
}
