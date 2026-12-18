import { useMemo, useState } from 'react'
import { Edges, Glyph } from './Diagram'
import { diagram, figureBounds, rasterSize } from './graphLayout'
import type { DraftContent } from './projectApi'

type Format = 'svg' | 'png' | 'jpg'
type Props = {
  value: DraftContent
  busy: boolean
  download: (unit: string, format: Format) => void
}

// 只序列化只读图，不带编辑手柄、选中态、页面样式或原文。两种位图都以同一份 SVG 为源。
export async function imageFile(svg: SVGSVGElement, format: Format) {
  const source = new Blob([new XMLSerializer().serializeToString(svg)],{ type: 'image/svg+xml' })
  if (format === 'svg') return source
  const url = URL.createObjectURL(source)
  try {
    const image = new Image()
    image.src = url
    await image.decode()
    const { width, height } = svg.viewBox.baseVal
    const canvas = document.createElement('canvas')
    Object.assign(canvas,rasterSize(width,height))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0,0,canvas.width,canvas.height)
    ctx.drawImage(image,0,0,canvas.width,canvas.height)
    return await encode(canvas,format === 'png' ? 'image/png' : 'image/jpeg')
  } finally {
    URL.revokeObjectURL(url)
  }
}

function encode(canvas: HTMLCanvasElement, type: string) {
  return new Promise<Blob>((resolve,reject) => canvas.toBlob(file => {
    if (file?.type === type) resolve(file)
    else reject(new Error('图片编码失败'))
  },type,0.95))
}

export function ResultFigures({ value, busy, download }: Props) {
  const { graph, layout } = value
  const [unit, choose] = useState('')
  const view = useMemo(() => diagram(graph,layout,unit),[graph,layout,unit])
  const bounds = figureBounds(view.nodes)
  return <div className="figure-preview">
    <div className="actions">
      <label>图示范围
        <select disabled={busy} value={unit} onChange={e => choose(e.target.value)}>
          <option value="">全部单元</option>
          {graph.units.map((u,i) => <option key={u.id} value={u.id}>{i+1} · {u.name}</option>)}
        </select>
      </label>
      {(['svg','png','jpg'] as const).map(format =>
        <button className="quiet" key={format} disabled={busy || !bounds}
          onClick={() => download(unit || 'all',format)}>下载 {format.toUpperCase()}</button>)}
    </div>
    {bounds ? <>
      <small>虚线表示跨单元引用。大图将等比缩小，放大查看请下载 SVG。</small>
      <FigureSvg view={view} />
    </> : <small>当前范围没有可绘制的命题或关系。</small>}
  </div>
}

export function FigureSvg({view}: {view: ReturnType<typeof diagram>}) {
  const bounds = figureBounds(view.nodes)
  if (!bounds) return null
  const index = new Map(view.nodes.map(node => [node.id,node]))
  return <svg {...bounds} role="img" aria-label="定稿论证图">
    <Edges wires={view.wires} index={index} />
    {view.nodes.map(n => <g key={n.id} data-node={n.id} transform={'translate('+n.x+' '+n.y+')'}>
      <Glyph node={n} />
    </g>)}
  </svg>
}
