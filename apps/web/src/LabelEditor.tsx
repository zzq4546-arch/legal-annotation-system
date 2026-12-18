import { useState } from 'react'
import { assign, compareLabels, incomplete, non, numbers, prop } from './labels'
import type { Source } from './segments'
import type { DraftContent } from './projectApi'
import type { Material } from './reviewApi'
import { SegmentText } from './SegmentText'

export type EditingProps = {
  heading?: string
  source: Source
  value: DraftContent
  change: (value: DraftContent) => void
  locked: boolean
}

function options(table: Record<string, string>) {
  return Object.entries(table).map(([code, text]) => <option key={code} value={code}>{code} · {text}</option>)
}

export function LabelEditor({ heading = '统一切分', source, value, change, locked }: EditingProps) {
  const [active, select] = useState('')
  const { spans } = value.graph
  const names = numbers(spans)
  const pending = spans.filter(incomplete)
  function locate(id: string, target: string) {
    select(id)
    document.getElementById(target + '-' + id)?.scrollIntoView({ block: 'nearest' })
  }
  return <fieldset className="edit-fields" disabled={locked}>
    <div className="columns">
      <section>
        <h2>{heading} · {spans.length} 段</h2>
        <SegmentText source={source} segments={spans} active={active} locate={id => locate(id, 'label')} />
        <small>点原文定位区间。命题和非命题分别编号，关系阶段再调整所属单元。</small>
        <button className="quiet" disabled={!pending.length} onClick={() => locate(pending[0].id, 'label')}>
          定位待标 · {pending.length}
        </button>
      </section>
      <section>
        <h2>我的要素</h2>
        <div className="segment-list">
          {spans.map((s, i) => <div id={'label-' + s.id} key={s.id}>
            <button className="choice" aria-pressed={active === s.id} onClick={() => locate(s.id, 'segment')}>
              {names[i]} · {source.text.slice(s.start, s.end)}
            </button>
            <select aria-label={'区间 ' + (i + 1) + ' 标签'} value={s.label ?? ''}
              onChange={e => change(assign(value, i, e.target.value))}>
              <option value="">待标注</option>
              <optgroup label="命题">{options(prop)}</optgroup>
              <optgroup label="非命题">{options(non)}</optgroup>
            </select>
            {s.label === 'GM-O' && <small>请复核是否已有更具体的一般规范类型。</small>}
          </div>)}
        </div>
      </section>
    </div>
  </fieldset>
}

export function LabelComparison({ source }: { source: Material }) {
  const [diff, filter] = useState(false)
  const [left, right] = source.copies.map(c => c.graph.spans)
  const { matched, exact, basic, kind } = compareLabels(left, right)
  return <>
    <strong>具体标签相同 {exact}/{left.length} · 基础类型相同 {basic}/{left.length}</strong>
    <small>命题与非命题分歧 {kind} 处。按统一切分 ID 对照，批准后各自沿用本人标签。</small>
    <label className="check"><input type="checkbox" checked={diff}
      onChange={e => filter(e.target.checked)} />仅看差异</label>
    <div className="version-list">
      {left.map((s, i) => {
        if (diff && s.label === matched[i]?.label) return null
        return <div key={s.id}>
          <strong>区间 {i + 1} · {s.label} / {matched[i]?.label ?? '缺失'}</strong>
          <p>{source.review.document.text.slice(s.start, s.end)}</p>
        </div>
      })}
    </div>
  </>
}
