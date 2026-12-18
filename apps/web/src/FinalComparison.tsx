import { useState } from 'react'
import { Diagram } from './Diagram'
import { compareLabels } from './labels'
import type { Material } from './reviewApi'

const reasons = { LABEL: '标签', UNIT: '单元', DIRECTION: '方向相反', MISSING: '仅一版有此项' }
type Variant = { id: string; label: string | null; unit: string | null }
export type ComparisonRow = {
  object_key: string; left: Variant | null; right: Variant | null; differences: (keyof typeof reasons)[]
}

function Summary({ source }: { source: Material }) {
  const [a,b] = source.copies.map(c => c.graph.spans)
  const { exact, basic, kind } = compareLabels(a,b)
  const links = source.review.comparison.filter(r => r.object_key.startsWith('relation:'))
  const hits = links.filter(r => r.left && r.right).length
  const rate = links.length ? hits + '/' + links.length + ' · ' + (100*hits/links.length).toFixed(2) + '%' : '无可比关系'
  return <div className="draft-bar">
    <strong>关系交并比 · {rate}</strong>
    <small>具体标签相同 {exact}/{a.length} · 基础类型相同 {basic}/{a.length} · 命题性质分歧 {kind} 处</small>
    <small>按原文编号展开，单元按名称提示差异。指标仅供复核。</small>
  </div>
}

function Item({ value, names }: { value: Variant | null; names: Map<string,string> }) {
  if (!value) return <span>缺失</span>
  return <span>{names.get(value.id)}{value.unit && <small>单元 {value.unit}</small>}</span>
}

export function FinalComparison({ source }: { source: Material }) {
  const { review, copies, names } = source
  const [mode, select] = useState('all')
  const changes = review.comparison.filter(r => r.differences.length)
  const rows = mode === 'diff' ? changes : review.comparison
  return <>
    <Summary source={source} />
    <label>终审对照<select value={mode} onChange={e => select(e.target.value)}>
      <option value="all">全部 · 高亮差异</option>
      <option value="diff">仅看差异 · {changes.length}</option>
      <option value="plain">关闭差异提示</option>
    </select></label>
    {!changes.length && review.status === 'OPEN' && !review.diagram_checked_revision &&
      <small>未发现分歧，仍需确认图示。</small>}
    <div className="comparison">
      <div className="pair">{copies.map((c,i) => <strong key={c.submission_id}>
        席位 {i+1} · {c.submission_id.slice(0,8)}
      </strong>)}</div>
      {rows.map(row => <CompareRow key={row.object_key} row={row} names={names}
        text={review.document.text} highlight={mode !== 'plain'} />)}
    </div>
    {copies.map((value,i) => <details key={value.submission_id}>
      <summary>席位 {i+1} · 已确认图示</summary>
      <small>快照 {value.submission_id}</small>
      <Diagram value={value} source={review.document} />
    </details>)}
  </>
}

type RowProps = { row: ComparisonRow; names: Map<string,string>[]; text: string; highlight: boolean }

export function CompareRow({ row, names, text, highlight }: RowProps) {
  const [type,start,end] = row.object_key.split(':')
  const hint = highlight ? row.differences.map(d => reasons[d]).join('、') : ''
  return <article data-diff={!!hint}>
    {hint && <small>{hint}</small>}
    {type === 'span' && <p>[{start}, {end}) {text.slice(Number(start),Number(end))}</p>}
    <div className="pair">
      <Item value={row.left} names={names[0]} />
      <Item value={row.right} names={names[1]} />
    </div>
  </article>
}
