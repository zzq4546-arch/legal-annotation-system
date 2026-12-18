import { useMemo, useState } from 'react'
import type { Source } from './segments'
import { createSegment, segmentLimit, type Segment } from './segments'
import { suggest, type Suggestion } from './suggestions'
import { SegmentText } from './SegmentText'

export type PreviewOptions = { onlyPeriod: boolean; excluded: Set<string> }

type Props = {
  source: Source
  segments: Segment[]
  options: PreviewOptions
  change: (options: PreviewOptions) => void
  accept: (next: Segment[], first: string) => void
  cancel: () => void
}

export function InitialCut(props: Props) {
  const { onlyPeriod } = props.options
  function setOnlyPeriod(next: boolean) {
    if (next !== onlyPeriod) props.change({ onlyPeriod: next, excluded: new Set() })
  }
  return <div className="initial-cut">
    <div className="line">
      <div className="actions">
        <strong>初切建议</strong>
        <button aria-pressed={!onlyPeriod} onClick={() => setOnlyPeriod(false)}>句号和分号</button>
        <button aria-pressed={onlyPeriod} onClick={() => setOnlyPeriod(true)}>仅句号</button>
      </div>
      <button className="quiet" onClick={props.cancel}>取消预览</button>
    </div>
    <details><summary>切分规则</summary><p>双引号内保持整体，过渡语跟随后文。非论证成分一般选「仅句号」，判决依据和态度声明可细分。采用后仍可逐个逗号复核。</p></details>
    <Preview key={String(onlyPeriod)} {...props} />
  </div>
}

function Preview({ source, segments, accept, options, change }: Props) {
  const { onlyPeriod, excluded } = options
  const result = useMemo(() => suggest(source, segments, onlyPeriod, segmentLimit), [source, segments, onlyPeriod])
  const { items, skipped, unbalanced, overflow } = result
  const [active, setActive] = useState(items[0]?.id ?? '')
  const selected = items.filter(item => !excluded.has(item.id))
  const highlights = useMemo(() => [...segments, ...items.map(item => ({ ...item, excluded: excluded.has(item.id) }))].sort((a, b) => a.start - b.start), [segments, items, excluded])
  const tooMany = selected.length + segments.length > segmentLimit

  function locate(id: string, target: 'segment' | 'hint') {
    setActive(id)
    document.getElementById(target + '-' + id)?.scrollIntoView({ block: 'nearest' })
  }

  function toggle(id: string) {
    const next = new Set(excluded)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    change({ onlyPeriod, excluded: next })
  }

  function toggleAll() {
    change({ onlyPeriod, excluded: excluded.size ? new Set() : new Set(items.map(item => item.id)) })
  }

  function apply() {
    // 预览不产生草稿 ID，确认后一次性插入，旧区间保持原样。
    const added = selected.map(createSegment)
    const next = [...segments, ...added].sort((a, b) => a.start - b.start)
    accept(next, added[0].id)
  }

  return <div className="columns">
    <section>
      <PreviewHeading count={items.length} />
      <SegmentText source={source} segments={highlights} active={active} locate={id => locate(id, 'hint')} />
      <small>已有 {segments.length} 个区间，跳过 {skipped} 个重叠句段。确认采用后才会写入草稿。</small>
      {unbalanced && <div role="alert">说理范围内的引号未配对，请人工核对边界。</div>}
    </section>
    <section>
      <div className="line">
        <h2>待核对 · {items.length}</h2>
        <button className="quiet" disabled={!items.length} onClick={toggleAll}>
          {excluded.size ? '全选' : '取消全选'}
        </button>
      </div>
      {items.length > 0 && <small>按标点建议切成以下句段。点击单条查看原文，取消勾选即可跳过。</small>}
      <SuggestionList items={items} text={source.text} active={active} excluded={excluded}
        locate={id => locate(id, 'segment')} toggle={toggle} />
      <ApplyButton count={selected.length} overflow={overflow} tooMany={tooMany} apply={apply} />
    </section>
  </div>
}

function PreviewHeading({ count }: { count: number }) {
  return <div className="line"><h2>切分预览</h2>{count > 0 && <small>当前句段用实色标出，其他建议带金色虚线。</small>}</div>
}

type ListProps = {
  items: Suggestion[]
  text: string
  active: string
  excluded: Set<string>
  toggle: (id: string) => void
  locate: (id: string) => void
}

function SuggestionList({ items, text, active, excluded, toggle, locate }: ListProps) {
  if (!items.length) return <div className="empty">没有可直接添加的完整句段。已划分的区间会自动跳过。可取消预览后手动调整。</div>
  return <div className="segment-list">
    {items.map((item, i) => <div className="suggestion-row" key={item.id} id={'hint-' + item.id}>
      <input type="checkbox" aria-label={'选用建议 ' + (i + 1)} checked={!excluded.has(item.id)}
        onChange={() => toggle(item.id)} />
      <button className="choice" aria-pressed={active === item.id} onClick={() => locate(item.id)}>
        <small>建议 {i + 1} · [{item.start}, {item.end})</small>
        {text.slice(item.start, item.end)}
      </button>
    </div>)}
  </div>
}

type ApplyProps = { count: number; overflow: boolean; tooMany: boolean; apply: () => void }

function ApplyButton({ count, overflow, tooMany, apply }: ApplyProps) {
  return <>
    {overflow && <small>仅展示前 {segmentLimit} 条建议，剩余内容请另行核对。</small>}
    {tooMany && <div role="alert">合计超过 {segmentLimit} 个区间，请减少选用数量。</div>}
    <button disabled={!count || tooMany} onClick={apply}>采用 {count} 条建议</button>
  </>
}
