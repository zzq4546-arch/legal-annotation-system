import { useEffect, useRef, useState } from 'react'
import { api, ApiError, projectRequest, useAction, type Extraction, type Frozen, type Preview } from './projectApi'
import { ErrorNotice } from './Feedback'

export function Extracted({ source }: { source: Extraction }) {
  const [index, select] = useState(-1)
  const { text, locations } = source
  const part = locations[index]
  const visible = part ? text.slice(part.start, part.end) : text
  return <>
    <strong>初始提取稿 · {source.parser}</strong>
    <small>{warning(source)}</small>
    {locations.length > 0 && <label>原件定位<select value={index} onChange={e => select(Number(e.target.value))}>
      <option value={-1}>全部提取文字</option>
      {locations.map((loc,i) => <option key={i} value={i}>{loc.label} · [{loc.start}, {loc.end})</option>)}
    </select></label>}
    <div className="reading" aria-label="初始提取稿">{visible.trim() ? visible : '此处没有可提取的文字。'}</div>
  </>
}

function warning(source: Extraction) {
  if (!source.text.trim()) return '没有可用文字。请对照原件手工录入，或在本地完成 OCR 后粘贴至预览区。'
  if (source.parser.startsWith('PDF')) {
    const missing = source.locations.filter(row => !source.text.slice(row.start,row.end).trim())
    return '请核对阅读顺序和换行。无文字页数为 ' + missing.length + '，图片内容需人工核对。'
  }
  if (source.parser.startsWith('DOCX')) return '按正文和表格段落顺序提取。请另行核对图片、文本框、页眉页脚与自动编号。'
  return '已统一换行符，请核对原件与正文。'
}

export function Duplicate({ project, preview, open, locked }: {
  project: string; preview: Preview; open: (doc: Frozen) => void; locked: boolean
}) {
  const action = useAction()
  const item = preview.duplicate
  if (!item) return null
  return <>
    <small>本项目已有相同原件「{item.title}」第 {item.version_no} 版。可复用已有版本，也可继续冻结为独立版本。</small>
    <button className="quiet" disabled={locked || action.busy} onClick={() => action.run(async () => {
      open(await api<Frozen>(project, '/documents/' + item.document_version_id))
    })}>查看已有版本</button>
    <ErrorNotice error={action.error} />
  </>
}

export function SourceCheck({ project, document }: { project: string; document: Frozen }) {
  const root = '/documents/' + document.document_version_id
  const [source, show] = useState<Extraction>()
  const action = useAction()
  return <>
    <div className="actions">
      <button className="quiet" disabled={action.busy} onClick={() => action.run(async () =>
        show(source ? undefined : await api<Extraction>(project,root + '/extraction')))}>
        {source ? '收起提取稿' : '核对提取稿'}
      </button>
      <OriginalDownload project={project} path={root + '/original'} id={document.document_version_id} hash={document.original_sha256} />
    </div>
    <ErrorNotice error={action.error} />
    {source && <>
      <small>{source.text === document.text ? '正文与提取稿相同。' : '正文经过人工校正。以下位置仅对应初始提取稿。'}</small>
      <Extracted source={source} />
    </>}
  </>
}

export function OriginalDownload({ project, path, id, hash }: {
  project: string; path: string; id: string; hash: string
}) {
  const action = useAction()
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  function download() {
    void action.run(async () => {
      const control = new AbortController()
      request.current = control
      const response = await projectRequest(project,path,{ signal: control.signal })
      const data = await response.arrayBuffer()
      const digest = await crypto.subtle.digest('SHA-256', data)
      if (control.signal.aborted) return
      saveOriginal(data, digest, id, hash, response)
    })
  }

  return <>
    <button className="quiet" disabled={action.busy} onClick={download}>下载原件</button>
    <ErrorNotice error={action.error} />
  </>
}

function saveOriginal(data: ArrayBuffer, digest: ArrayBuffer, id: string, expected: string, response: Response) {
  const hash = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2,'0')).join('')
  if (hash !== expected) throw new ApiError('原件摘要不符，已停止下载。', 'DIGEST_MISMATCH', 409)
  const header = response.headers.get('Content-Disposition') ?? ''
  const extension = /\.(pdf|docx|txt)"?$/i.exec(header)?.[1] ?? 'bin'
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([data]))
  link.download = 'original-' + id + '.' + extension
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
