import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { diagram } from './graphLayout'
import { FigureSvg, imageFile } from './ResultFigures'
import type { DraftContent } from './projectApi'

type Format = 'svg' | 'png' | 'jpg'

async function encode(svg: SVGSVGElement, format: Format) {
  const file = await imageFile(svg,format)
  return new Promise<string>((resolve,reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = reject
    reader.readAsDataURL(file)
  })
}

// 后台只接收服务端取出的图和坐标。沿用预览组件，跳过空单元。
export async function render({graph,layout}: DraftContent, unit: string, formats: Format[]) {
  const root = createRoot(document.body)
  const view = diagram(graph,layout,unit === 'all' ? '' : unit)
  flushSync(() => root.render(<FigureSvg view={view} />))
  const svg = document.querySelector('svg')
  const files: Record<string,string> = {}
  if (svg) for (const format of formats) files[format] = await encode(svg,format)
  root.unmount()
  return files
}
