import { useRef, useState } from 'react'
import { FilePicker, type FilePickerHandle } from './FilePicker'
import { documentPolicy } from './fileRules'
import { useCreation, useList } from './projectApi'
import { CreationStatus, ErrorNotice, ListNotice } from './Feedback'
import { active, labels, useProgress, type Batch, type Context, type Item, type Result } from './importApi'
import { ImportReview } from './ImportReview'
import { FailureReport } from './FailureReport'
import { BatchDispatch } from './BatchDispatch'

type Props = {
  project: string; setDirty: (dirty: boolean) => void; canLeave: () => boolean; openWork: (id: string) => void
}

export function BatchImports(props: Props) {
  const [batch, select] = useState<Batch>()
  const [editing, edit] = useState<Item>()
  function close() {
    props.setDirty(false)
    edit(undefined)
  }
  if (!batch) return <Start project={props.project} open={select} />
  const path = '/imports/' + batch.batch_id
  if (editing) return <ImportReview {...props} path={path + '/items/' + editing.item_id} item={editing}
    done={close} cancel={() => { if (props.canLeave()) close() }} />
  return <Progress {...props} path={path} batch={batch} edit={edit} back={() => select(undefined)} />
}

function Start({ project, open }: { project: string; open: (batch: Batch) => void }) {
  const list = useList<Batch>(project, '/imports')
  const [name, title] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [fileError, setFileError] = useState('')
  const picker = useRef<FilePickerHandle>(null)
  const create = useCreation<Result>(project, '/imports', result =>
    open({ batch_id: result.batch_id, name, created_at: '' }))

  function chooseFiles(next: File[]) {
    setFiles(next)
    setFileError('')
  }

  function upload(form: HTMLFormElement) {
    if (!files.length) {
      setFileError('请选择文件')
      picker.current?.focus()
      return
    }
    if (!form.reportValidity()) return
    const data = new FormData(form)
    data.delete('files')
    files.forEach(file => data.append('files', file, file.name))
    void create.send(data)
  }

  return <div className="columns">
    <section>
      <h2>新建导入批次</h2>
      <form noValidate onSubmit={e => { e.preventDefault(); upload(e.currentTarget) }}>
        <fieldset disabled={create.pending}>
          <label>批次名称<input name="name" value={name} onChange={e => title(e.target.value)} maxLength={100} required /></label>
          <FilePicker ref={picker} name="files" label="选择多份文书" policy={documentPolicy(true)} multiple
            value={files} onChange={chooseFiles} disabled={create.pending} error={fileError}
            onClearError={() => setFileError('')}/>
          <button>{create.busy ? '上传中…' : '上传'}</button>
        </fieldset>
      </form>
      <CreationStatus action={create} label="上传" />
    </section>
    <section>
      <div className="line"><h2>导入批次</h2><button className="quiet" onClick={list.refresh}>刷新批次</button></div>
      <ListNotice list={list} empty="暂无批次。" hint="选择文书并填写批次名称后提交，解析进度会显示在这里。" />
      {list.items.map(batch => <div className="row line" key={batch.batch_id}>
        <div>{batch.name}<small>{new Date(batch.created_at).toLocaleString()}</small></div>
        <button onClick={() => open(batch)}>查看进度</button>
      </div>)}
    </section>
  </div>
}

type ProgressProps = Props & { path: string; batch: Batch; edit: (row: Item) => void; back: () => void }

function Progress({ project, path, batch, edit, back, openWork }: ProgressProps) {
  const { items, error, refresh } = useProgress(project,path)
  const done = items.filter(row => !active(row)).length
  const failed = items.filter(row => row.state === 'FAILED').length
  const ctx = { project, path, refresh }
  return <>
    <section>
      <div className="line"><h2>{batch.name}</h2>
        <div className="actions">
          <button className="quiet" onClick={refresh}>刷新进度</button>
          <button className="quiet" onClick={back}>返回批次列表</button>
        </div>
      </div>
      <ErrorNotice error={error} />
      <div aria-live="polite">已处理 {done} / {items.length} · 失败 {failed} 份</div>
      <FailureReport project={project} path={path} batch={batch.batch_id} />
      {items.map(row => <article className="row" key={row.item_id + row.revision + row.state}>
        <div className="line">
          <div><strong>{row.position} · {row.filename}</strong>
            <small>{labels[row.state]}</small>
            {row.title && <small>{row.title}{row.case_type ? ' · ' + row.case_type : ''}</small>}
            <details className="meta-details"><summary>解析记录</summary><small>第 {row.revision} 版 · 本版解析 {row.attempts} 次</small></details>
          </div>
          <ItemActions {...ctx} row={row} edit={edit} openWork={openWork} />
        </div>
        {row.failure && <small role="alert">{row.failure}</small>}
      </article>)}
    </section>
    <BatchDispatch {...ctx} items={items} />
  </>
}

type ActionProps = Context & { row: Item; edit: (item: Item) => void; openWork: (id: string) => void }

function ItemActions(props: ActionProps) {
  const { project, path, row, edit, refresh, openWork } = props
  const cancel = useCreation<Result>(project,path+'/items/'+row.item_id+'/cancel',refresh)
  if (row.work_item_id) return <button onClick={() => openWork(row.work_item_id!)}>查看轮次</button>
  if (row.state === 'CONFIRMED') return null
  if (['FAILED','CANCELLED'].includes(row.state)) return <Retry {...props} />
  return <div className="actions">
    {row.state === 'READY' && <button disabled={cancel.pending} onClick={() => edit(row)}>校正与确认</button>}
    <button className="quiet" disabled={cancel.pending} onClick={() => cancel.send({ revision: row.revision })}>取消此项</button>
    <CreationStatus action={cancel} label="取消" />
  </div>
}

function Retry({ project, path, row, refresh }: ActionProps) {
  const retry = useCreation<Result>(project,path+'/retry',refresh)
  const [files, setFiles] = useState<File[]>([])
  function send(form: HTMLFormElement) {
    const data = new FormData(form)
    data.delete('file')
    if (files[0]) data.append('file', files[0], files[0].name)
    data.set('item_id', row.item_id)
    data.set('revision', String(row.revision))
    void retry.send(data)
  }
  return <form onSubmit={e => { e.preventDefault(); send(e.currentTarget) }}>
    <fieldset disabled={retry.pending}>
      <FilePicker name="file" label="替换文件（选填）" policy={documentPolicy(false)} value={files}
        onChange={setFiles} disabled={retry.pending}/>
      <button>{retry.busy ? '处理中…' : '重试此项'}</button>
    </fieldset>
    <CreationStatus action={retry} label="重试" />
  </form>
}
