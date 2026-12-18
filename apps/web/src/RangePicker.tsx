import { useMemo, useRef, useState } from 'react'
import type { Preview, Span } from './projectApi'
import { excerpt, reasoningHints, type Hint } from './reasoningRange'

type Props = {
  preview: Preview; title: string; locked: boolean; changed?: () => void
  confirm: (span: Span, text: string) => void; cancel: () => void
}

function initial(preview: Preview, hints: Hint[]) {
  if (hints.length === 1 && hints[0].bounded) return hints[0]
  return preview.suggested_reasoning_span ?? { start: 0, end: 0 }
}

export function RangePicker({ preview, title, locked, confirm, cancel, changed }: Props) {
  const [text, edit] = useState(preview.text)
  const hints = useMemo(() => reasoningHints(text), [text])
  const [span, setSpan] = useState<Span>(() => initial(preview, hints))
  const area = useRef<HTMLTextAreaElement>(null)
  const { start, end } = span
  const selected = excerpt(text, span)
  const complete = selected.trim() && !/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(selected)

  function useSelection() {
    const field = area.current!
    setSpan({ start: field.selectionStart, end: field.selectionEnd })
  }

  function correct(value: string) {
    edit(value)
    // 哪怕只改了一个字也要重新选择，避免旧坐标恰好落在另一段合法文字上。
    setSpan({ start: 0, end: 0 })
    changed?.()
  }

  return <fieldset disabled={locked}>
    <p className="field-note">修改正文后，请重新选择说理范围。</p>
    <label>预览原文<textarea ref={area} value={text} rows={10} onChange={e => correct(e.target.value)} /></label>
    <div className="actions">
      <button type="button" className="quiet" onClick={useSelection}>使用此范围</button>
      <button type="button" className="quiet" onClick={() => setSpan({ start: 0, end: text.length })}>选择全文</button>
      {text !== preview.text && <button className="quiet" onClick={() => correct(preview.text)}>还原提取稿</button>}
    </div>
    <Candidates hints={hints} choose={setSpan} />
    <div className="pair">
      <label>起点（包含）<input type="number" min={0} max={text.length} value={start}
        onChange={e => setSpan({ start: Number(e.target.value), end })} /></label>
      <label>终点（不含）<input type="number" min={1} max={text.length} value={end}
        onChange={e => setSpan({ start, end: Number(e.target.value) })} /></label>
    </div>
    <small>共 {text.length} 个字符</small>
    <details className="meta-details"><summary>核对原件信息</summary><small>原件 SHA-256 · {preview.original_sha256}</small></details>
    <strong>{title} · [{start}, {end})</strong>
    {complete ? <div className="reading excerpt"><mark>{selected}</mark></div>
      : <div role="alert">请选择非空范围，边界不能切断字符。</div>}
    <div className="actions">
      <button disabled={!complete} onClick={() => confirm(span, text)}>确认并冻结</button>
      <button className="quiet" onClick={cancel}>取消预览</button>
    </div>
  </fieldset>
}

function Candidates({ hints, choose }: { hints: Hint[]; choose: (s: Span) => void }) {
  if (!hints.length) return <small>未定位到说理起始语，请手动选取或核对全文。</small>
  return <>
    <small>请核对高亮内容，必要时手动调整起止位置。</small>
    <div className="actions">{hints.map(h => <button key={h.start} className="quiet" onClick={() => choose(h)}>
      {h.marker} · [{h.start}, {h.end}){!h.bounded && ' · 未找到结束语'}
    </button>)}</div>
  </>
}
