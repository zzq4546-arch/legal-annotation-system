import { Duplicate, Extracted, SourceCheck } from './ExtractionView'
import { RangePicker } from './RangePicker'
import { CreationStatus, ErrorNotice, ListNotice } from './Feedback'
import { useRef, useState } from 'react'
import { FilePicker, type FilePickerHandle } from './FilePicker'
import { documentPolicy } from './fileRules'
import { api, useAction, useCreation, useList, type DocumentRef, type Frozen,
  type Preview, type Span, type Member, type GuideRef, type Work } from './projectApi'

type Props = { id: string; created: (workId: string) => void; preparation?: boolean }

export function Library({ id, created, preparation = false }: Props) {
  const list = useList<DocumentRef>(id, '/documents')
  const [document, show] = useState<Frozen>()
  const [parent, revise] = useState<Frozen>()
  const action = useAction()

  function open(next: Frozen) {
    show(next)
    revise(undefined)
    list.refresh()
  }

  function start(previous?: Frozen) {
    show(undefined)
    revise(previous)
  }

  return (
    <>
      {document ? <div className="columns">
        <section>
          <div className="line"><h2>正文与范围已冻结</h2>
            <button className="quiet" onClick={() => start()}>导入新文书</button>
          </div>
          <Original document={document} />
          <SourceCheck key={document.document_version_id} project={id} document={document} />
          <button className="quiet" onClick={() => start(document)}>为此文书追加版本</button>
        </section>
          {!preparation && <Dispatch key={document.document_version_id} id={id} doc={document} created={created} />}
      </div> : <Import key={parent?.document_id ?? 'new'} id={id} previous={parent} done={open} cancel={() => start()} />}
      <section className="library-list">
        <div className="line"><h2>冻结版本</h2>
          <button className="quiet" onClick={list.refresh}>刷新版本</button>
        </div>
        <ListNotice list={list} empty="尚未导入文书。" hint="上传或粘贴裁判文书，核对说理范围后保存。" />
        {list.items.map(item => <div className="row line" key={item.document_version_id}>
          <span>{item.title} · 第 {item.version_no} 版</span>
          <button className="quiet" disabled={action.busy} onClick={() => action.run(async () =>
            open(await api<Frozen>(id, '/documents/' + item.document_version_id)))}>{preparation ? '查看版本' : '查看与分派'}</button>
        </div>)}
        <ErrorNotice error={action.error} />
      </section>
    </>
  )
}

export function Original({ document }: { document: Frozen }) {
  const { start, end } = document.reasoning_span
  return <>
    <strong>{document.title} · 第 {document.version_no} 版</strong>
    {(document.metadata.case_number || document.metadata.case_type) &&
      <div>{[document.metadata.case_number, document.metadata.case_type].filter(Boolean).join(' · ')}</div>}
    <div className="reading">{document.text.slice(0, start)}<mark>{document.text.slice(start, end)}</mark>{document.text.slice(end)}</div>
    <details className="meta-details"><summary>核对原文信息</summary>
      <small>说理范围：第 {start + 1} 至 {end} 字</small>
      <small>原件摘要 · {document.original_sha256}</small>
      <small>正文摘要 · {document.text_sha256}</small>
    </details>
  </>
}

type ImportProps = { id: string; previous?: Frozen; done: (doc: Frozen) => void; cancel: () => void }

function readForm(form: HTMLFormElement) {
  const data = new FormData(form)
  for (const name of ['case_number', 'case_type']) {
    if (!data.get(name)) data.delete(name)
  }
  return data
}

function previewFields(data: FormData, preview: Preview, text: string) {
  data.set('original_sha256', preview.original_sha256)
  data.set('extraction_sha256', preview.extraction_sha256)
  if (text !== preview.text) data.set('corrected_text', text)
}

function PreviewPlaceholder({ busy, paste }: { busy: boolean; paste: boolean }) {
  if (!busy) return <div className="empty">预览后在这里核对说理范围</div>
  return <div className="empty">{paste ? '正在读取正文…' : '正在处理文件…'}</div>
}

function previewButtonLabel(busy: boolean, paste: boolean) {
  if (!busy) return '预览正文'
  return paste ? '处理中…' : '上传中…'
}

function Import({ id, previous, done, cancel }: ImportProps) {
  const [paste, setPaste] = useState(false)
  const [preview, show] = useState<Preview>()
  const [title, setTitle] = useState(() => previous?.title ?? '')
  const [files, setFiles] = useState<File[]>([])
  const [fileError, setFileError] = useState('')
  const picker = useRef<FilePickerHandle>(null)
  const source = useRef<HTMLFormElement>(null)
  const action = useAction()
  const freeze = useCreation<Frozen>(id, '/documents', done, code => {
    if (code === 'DOCUMENT_PREVIEW_CHANGED') show(undefined)
  })
  const locked = freeze.pending || action.busy

  function reset() {
    show(undefined)
    action.clear()
    freeze.clear()
  }

  function chooseFiles(next: File[]) {
    reset()
    setFiles(next)
    setFileError('')
    if (!previous && next[0]) setTitle(next[0].name.replace(/\.(txt|pdf|docx)$/i, ''))
  }

  function previewSource() {
    const form = source.current!
    const fields = new FormData(form)
    const upload = new FormData()
    if (paste) upload.set('text', fields.get('text')!)
    else {
      if (!files.length) {
        setFileError('请选择文件')
        picker.current?.focus()
        return
      }
      upload.append('file', files[0], files[0].name)
    }
    if (!form.reportValidity()) return
    reset()
    setFileError('')
    void action.run(async () => {
      const next = await api<Preview>(id, '/documents/preview', { method: 'POST', data: upload })
      show(next)
    })
  }

  function confirm(span: Span, text: string) {
    const form = source.current
    if (!form || !preview || !form.reportValidity()) return
    const data = readForm(form)
    if (previous) data.set('document_id', previous.document_id)
    previewFields(data, preview, text)
    data.set('reasoning_start', String(span.start))
    data.set('reasoning_end', String(span.end))
    void freeze.send(data)
  }

  return <div className="columns import">
    <section>
      <SourceFields previous={previous} title={title} setTitle={setTitle} paste={paste}
        setPaste={setPaste} reset={reset} locked={locked} source={source} previewSource={previewSource} cancel={cancel}
        files={files} chooseFiles={chooseFiles} fileError={fileError} clearFileError={() => setFileError('')} picker={picker} busy={action.busy}/>
      <ErrorNotice error={action.error} />
      {preview && <>
        <Duplicate project={id} preview={preview} open={done} locked={locked} />
        <Extracted source={preview} />
      </>}
    </section>
    <section>
      <h2>核对裁判理由</h2>
      {preview ? <RangePicker preview={preview} title={title} locked={locked} confirm={confirm} cancel={reset} />
        : <PreviewPlaceholder busy={action.busy} paste={paste}/>}
      <CreationStatus action={freeze} label="冻结" />
    </section>
  </div>
}

type SourceProps = {
  previous?: Frozen; title: string; setTitle: (title: string) => void
  paste: boolean; setPaste: (value: boolean) => void; reset: () => void
  locked: boolean; source: React.RefObject<HTMLFormElement | null>
  previewSource: () => void; cancel: () => void
  files: File[]; chooseFiles: (files: File[]) => void; fileError: string; clearFileError: () => void
  picker: React.RefObject<FilePickerHandle | null>; busy: boolean
}

function SourceFields(props: SourceProps) {
  const { previous, title, setTitle, paste, setPaste, reset, locked, source, previewSource, cancel } = props
  const metadata = previous?.metadata
  return <>
      <h2>{previous ? '追加文书版本' : '导入文书'}</h2>
      <form ref={source} noValidate onSubmit={event => { event.preventDefault(); previewSource() }}>
        <fieldset disabled={locked}>
          <div className="actions source-tabs">
            <button type="button" aria-pressed={!paste} onClick={() => { setPaste(false); reset() }}>上传文件</button>
            <button type="button" aria-pressed={paste} onClick={() => { setPaste(true); reset() }}>粘贴正文</button>
          </div>
          {paste ? <label>文书正文<textarea required rows={7} name="text" onChange={reset} /></label>
            : <FilePicker ref={props.picker} name="file" label="文书文件" policy={documentPolicy(false)}
                value={props.files} onChange={props.chooseFiles} disabled={locked} error={props.fileError}
                onClearError={props.clearFileError}/>}
          <label>文书标题<input name="title" required maxLength={200} value={title}
            onChange={event => setTitle(event.target.value)} readOnly={!!previous} /></label>
          <label>案号（选填）<input name="case_number" maxLength={100} defaultValue={metadata?.case_number} /></label>
          <label>案例类型（选填）<input name="case_type" maxLength={100} defaultValue={metadata?.case_type} /></label>
          <button>{previewButtonLabel(props.busy, props.paste)}</button>
          {previous && <button type="button" className="quiet" onClick={cancel}>取消追加</button>}
        </fieldset>
      </form>
  </>
}

function Dispatch({ id, doc, created }: Props & { doc: Frozen }) {
  const members = useList<Member>(id, '/members')
  const guides = useList<GuideRef>(id, '/guides')
  const [trial, setTrial] = useState(false)
  const task = useCreation<Work>(id, trial ? '/trials' : '/tasks', work => created(work.work_item_id))
  const slots = trial ? [['试标员','ANNOTATE'],['主裁','LEAD_REVIEW']] :
    [['标注员甲','ANNOTATE'],['标注员乙','ANNOTATE'],['主裁','LEAD_REVIEW']]

  function assign(form: FormData) {
    void task.send({
      title: form.get('title'), document_version_id: doc.document_version_id,
      guide_version_id: form.get('guide'),
      ...(trial ? { annotator_id:form.get('0'), lead_user_id:form.get('1'), reason:form.get('reason') } :
        { annotator_ids:[form.get('0'),form.get('1')], lead_user_id:form.get('2') }),
    })
  }

  return <section>
    <h2>创建分派</h2>
    <label>分派模式<select disabled={task.pending} value={trial ? 'trial' : 'formal'}
      onChange={e => setTrial(e.target.value==='trial')}>
      <option value="formal">正式研究 · 双人独立标注</option>
      <option value="trial">单人试标 · 仅供校准</option>
    </select></label>
    {members.status || guides.status}
    <form onSubmit={event => { event.preventDefault(); assign(new FormData(event.currentTarget)) }}>
      <fieldset disabled={task.pending}>
        <DispatchNote trial={trial} />
        <label>任务名称<input name="title" defaultValue={doc.title} required maxLength={200} /></label>
        <AssignmentFields guides={guides.items} members={members.items} slots={slots} />
        <button>创建分派</button>
      </fieldset>
    </form>
    <CreationStatus action={task} label="分派" />
  </section>
}

function DispatchNote({ trial }: { trial: boolean }) {
  if (!trial) return null
  return <>
    <small>选择一名试标员和一名独立主裁。不计双人一致率，不签发或导出正式定稿。</small>
    <label>试标原因<input name="reason" maxLength={500} required /></label>
  </>
}

export function AssignmentFields({ guides, members, slots }: {
  guides: GuideRef[]; members: Member[]; slots: string[][]
}) {
  return <>
        <label>指南版本<select name="guide" required>
          {guides.map(g => <option key={g.guide_version_id} value={g.guide_version_id}>{g.version}</option>)}
        </select></label>
        {slots.map(([name, role], index) => <label key={name}>{name}
          <select aria-label={name} name={String(index)} required defaultValue="">
            <option value="" disabled>请选择</option>
            {members.filter(m => m.capabilities.includes(role)).map(m =>
              <option key={m.user_id} value={m.user_id}>{m.login}</option>)}
          </select>
        </label>)}
  </>
}
