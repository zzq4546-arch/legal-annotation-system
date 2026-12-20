import { useEffect, useRef, useState } from 'react'
import { api, useAction, useCreation, useList, projectRequest, type DraftContent } from './projectApi'
import { useDraft } from './useDraft'
import { CreationStatus, ErrorNotice, ListNotice } from './Feedback'
import { DraftPanel } from './DraftWorkspace'
import { SegmentEditor } from './SegmentEditor'
import { LabelEditor } from './LabelEditor'
import { RelationEditor } from './RelationEditor'
import { incomplete } from './labels'
import { omissions } from './segments'
import { FigureSvg, imageFile } from './ResultFigures'
import { diagram } from './graphLayout'
import { Brand } from './Studio'
import { save } from './Archives'
import { FilePicker } from './FilePicker'
import { documentPolicy } from './fileRules'

const path = '/personal/documents'
const sample = '乙在收货单上签了字。乙已收到货物。'
type Document = { document_id: string; title: string; revision: number }
type Open = { title: string; id: string; local?: DraftContent }

function initial(id: string, text: string): DraftContent {
  return { text, layout: {}, graph: { schema_version: '2.0', document_version_id: id,
    guide_version_id: id, offset_unit: 'utf16', spans: [], relations: [], units: [] } }
}

export function PersonalAnnotations({ back }: { back: () => void }) {
  const docs = useList<Document>(null, path)
  const [open, setOpen] = useState<Open>()
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const dirty = useRef(false)

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current) e.preventDefault()
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [])

  function leave() {
    if (dirty.current && !window.confirm('当前修改尚未存入账号，确定离开吗？')) return
    if (!open) return back()
    dirty.current = false
    setOpen(undefined)
    docs.refresh()
  }

  return <main className="home">
    <header className="identity"><Brand/><button className="quiet" onClick={leave}>{open ? '返回我的标注' : '返回首页'}</button></header>
    <h1>{open?.title ?? '我的标注'}</h1>
    {open ? (open.local ? <Temporary key={open.id} entry={open} source={open.local}
      dirty={dirty} saved={doc => setOpen({ id: doc.document_id, title: doc.title })} />
      : <Saved key={open.id} entry={open} dirty={dirty} />) : <>
      <section>
        <h2>新建标注</h2>
        <button onClick={() => {
          const id = crypto.randomUUID()
          setOpen({ id, title: '签收单示例', local: initial(id, sample) })
        }}>打开签收单示例</button>
        <form onSubmit={event => {
          event.preventDefault()
          if (!title.trim() || !text.trim()) return
          const id = crypto.randomUUID()
          setOpen({ id, title: title.trim(), local: initial(id, text) })
        }}>
          <label>文书名称<input required maxLength={100} value={title} onChange={e => setTitle(e.target.value)}/></label>
          <label>文书正文<textarea required rows={6} value={text} onChange={e => setText(e.target.value)}/></label>
          <ImportPersonal imported={(filename, value) => {
            setText(value)
            setTitle(filename.replace(/\.[^.]+$/, '').slice(0, 100))
          }}/>
          <button>开始临时标注</button>
        </form>
      </section>
      <section>
        <h2>已保存的个人文书</h2>
        <ListNotice list={docs} empty="暂无已保存的个人文书。"/>
        {docs.items.map(doc => <div className="row line" key={doc.document_id}>
          <span>{doc.title} · 第 {doc.revision} 版</span>
          <button className="quiet" onClick={() => setOpen({ id: doc.document_id, title: doc.title })}>继续标注</button>
        </div>)}
      </section>
    </>}
  </main>
}

function ImportPersonal({ imported }: { imported: (name: string, text: string) => void }) {
  const [files, setFiles] = useState<File[]>([])
  const action = useAction()
  function extract() {
    const file = files[0]
    if (!file) return
    void action.run(async () => {
      const data = new FormData()
      data.set('file', file)
      imported(file.name, (await api<{ text: string }>(null, path + '/extract', { method: 'POST', data })).text)
    })
  }
  return <>
    <FilePicker name="personal-file" label="导入 PDF、Word 或 TXT" policy={documentPolicy(false)}
      value={files} onChange={setFiles} disabled={action.busy} error={action.error}/>
    <button type="button" className="quiet" disabled={action.busy || !files.length} onClick={extract}>上传并预览正文</button>
  </>
}

type Dirty = { current: boolean }

function Temporary({ entry, source, dirty, saved }: { entry: Open; source: DraftContent; dirty: Dirty; saved: (doc: Document) => void }) {
  const [value, change] = useState(source)
  const create = useCreation<Document>(null, path, saved)
  useEffect(() => { dirty.current = true; return () => { dirty.current = false } }, [dirty])
  return <>
    <section>
      <button disabled={create.pending || create.busy}
        onClick={() => create.send({ document_id: entry.id, title: entry.title, content: value })}>保存到我的标注</button>
      <CreationStatus action={create} label="个人文书保存" />
    </section>
    <PersonalEditor value={value} change={change} locked={create.pending || create.busy}/>
  </>
}

function Saved({ entry, dirty }: { entry: Open; dirty: Dirty }) {
  const url = path + '/' + entry.id
  const draft = useDraft(null, url, null, false)
  const [version, setVersion] = useState(1)
  const [history, setHistory] = useState<DraftContent & { revision: number }>()
  const action = useAction()
  useEffect(() => { dirty.current = draft.dirty; return () => { dirty.current = false } }, [dirty, draft.dirty])
  if (draft.rejection) return <ErrorNotice error={draft.rejection}/>
  if (!draft.value) return <DraftPanel draft={draft} phase="RELATING" text="" choose={() => {}} outdated={false}/>
  return <>
    <DraftPanel draft={draft} phase="RELATING" text={draft.value.text!} outdated={false}
      choose={(latest, keep) => keep ? draft.redo(latest) : draft.restore(latest)}/>
    <section>
      <form onSubmit={e => {
        e.preventDefault()
        void action.run(async () => setHistory(await api<DraftContent & { revision: number }>(null, url + '/versions/' + version)))
      }}>
        <label>历史版本<input type="number" min={1} max={draft.base?.revision} value={version}
          onChange={e => setVersion(Number(e.target.value))} required/></label>
        <button disabled={action.busy}>查看版本</button>
        {history && <button type="button" className="quiet" onClick={() => setHistory(undefined)}>关闭历史版本</button>}
      </form>
      <ErrorNotice error={action.error}/>
      {history && <><pre className="source-text">{history.text}</pre><PersonalExport value={history}/>
        <WorkbookDownload documentPath={url} revision={history.revision}/></>}
    </section>
    <WorkbookDownload documentPath={url} revision={draft.base!.revision}/>
    <PersonalEditor value={draft.value} change={draft.change} locked={draft.locked}/>
  </>
}

function WorkbookDownload({ documentPath, revision }: { documentPath: string; revision: number }) {
  const action = useAction()
  return <>
    <button className="quiet" disabled={action.busy} onClick={() => action.run(async () => {
      const response = await projectRequest(null, documentPath + '/versions/' + revision + '/export.xlsx')
      save(await response.blob(), '个人标注-第' + revision + '版.xlsx')
    })}>导出第 {revision} 版 Excel</button>
    <ErrorNotice error={action.error}/>
  </>
}

function PersonalEditor({ value, change, locked }: { value: DraftContent; change: (value: DraftContent) => void; locked: boolean }) {
  const [stage, setStage] = useState('切分')
  const [past, setPast] = useState<DraftContent[]>([])
  const [future, setFuture] = useState<DraftContent[]>([])
  const source = { text: value.text!, reasoning_span: { start: 0, end: value.text!.length } }

  function edit(next: DraftContent) {
    setPast(items => [...items.slice(-29), value])
    setFuture([])
    change({ ...next, text: source.text })
  }

  function revise(next: DraftContent) {
    if (value.graph.relations.length && !window.confirm('修改切分或标签会移除当前连线。确定修改吗？')) return
    edit({ ...next, graph: { ...next.graph, relations: [] }, layout: {} })
  }

  function undo() {
    const previous = past.at(-1)
    if (!previous) return
    setFuture(items => [value, ...items])
    setPast(items => items.slice(0,-1))
    change(previous)
  }

  function redo() {
    const next = future[0]
    if (!next) return
    setPast(items => [...items, value])
    setFuture(items => items.slice(1))
    change(next)
  }

  return <div className="segmentation">
    <section className="actions">
      {['切分', '要素', '关系与图示'].map(name =>
        <button key={name} aria-pressed={stage === name} onClick={() => setStage(name)}>{name}</button>)}
      <button className="quiet" disabled={locked || !past.length} onClick={undo}>撤销</button>
      <button className="quiet" disabled={locked || !future.length} onClick={redo}>重做</button>
    </section>
    <EditStage stage={stage} source={source} value={value} locked={locked} edit={edit} revise={revise}/>
    <PersonalExport value={value}/>
  </div>
}

function canRelate(source: Parameters<typeof omissions>[0], value: DraftContent) {
  const spans = value.graph.spans
  return spans.length > 0 && !omissions(source, spans).length && !spans.some(incomplete)
}

function EditStage({ stage, source, value, locked, edit, revise }: {
  stage: string; source: Parameters<typeof omissions>[0]; value: DraftContent; locked: boolean
  edit: (value: DraftContent) => void; revise: (value: DraftContent) => void
}) {
  if (stage === '切分') return <SegmentEditor source={source} segments={value.graph.spans} blocked={false} locked={locked}
    edit={spans => revise({ ...value, graph: { ...value.graph, spans } })}/>
  if (stage === '要素') return <LabelEditor heading="命题与非命题" source={source} value={value} locked={locked} change={revise}/>
  if (!canRelate(source, value)) return <p role="status">请补齐非空白正文的切分并为每段标注要素，再编辑论证关系。</p>
  return <RelationEditor source={source} value={value} locked={locked} change={edit}/>
}

function PersonalExport({ value }: { value: DraftContent }) {
  const svg = useRef<HTMLDivElement>(null)
  const action = useAction()
  const [open, setOpen] = useState(false)
  return <section>
    <button className="quiet" onClick={() => setOpen(!open)}>{open ? '收起导出' : '预览与导出'}</button>
    {open && <>
      <div ref={svg} className="figure-preview"><FigureSvg view={diagram(value.graph, value.layout, '')}/></div>
      <div className="actions">
        <button onClick={() => save(new Blob([JSON.stringify({ text: value.text, graph: value.graph, layout: value.layout }, null, 2)],
          { type: 'application/json' }), '个人标注.json')}>下载 JSON</button>
        {value.graph.spans.some(span => span.kind === 'proposition') && (['png', 'jpg', 'svg'] as const).map(format =>
          <button className="quiet" key={format} disabled={action.busy} onClick={() => action.run(async () => {
            const image = svg.current?.querySelector('svg')
            if (image) save(await imageFile(image, format), '个人标注.' + format)
          })}>下载 {format.toUpperCase()}</button>)}
      </div>
      <ErrorNotice error={action.error}/>
    </>}
  </section>
}
