import { useEffect, useRef, useState } from 'react'
import { api, message, useCreation, type Preview, type Span, type Frozen } from './projectApi'
import { CreationStatus, ErrorNotice } from './Feedback'
import { Original } from './Documents'
import { Extracted, OriginalDownload } from './ExtractionView'
import { RangePicker } from './RangePicker'
import type { Item, Result } from './importApi'

type Props = {
  project: string; path: string; item: Item; done: () => void; cancel: () => void
  setDirty: (value: boolean) => void
}

function useRead<T>(project: string, path: string) {
  const [data, show] = useState<T>()
  const [error, fail] = useState('')
  useEffect(() => {
    const control = new AbortController()
    api<T>(project, path, { signal: control.signal })
      .then(value => { if (!control.signal.aborted) show(value) })
      .catch(cause => { if (!control.signal.aborted) fail(message(cause)) })
    return () => control.abort()
  }, [project,path])
  return { data,error }
}

export function ImportReview(props: Props) {
  const { project, path, item, cancel } = props
  const { data, error } = useRead<Preview>(project,path + '?revision=' + item.revision)
  if (!data) return <section>
    <ErrorNotice error={error} />
    {!error && <small>正在读取提取稿…</small>}
    <button className="quiet" onClick={cancel}>返回批次</button>
  </section>
  return <Editor {...props} preview={data} />
}

function Editor({ project, path, item, preview, done, cancel, setDirty }: Props & { preview: Preview }) {
  const form = useRef<HTMLFormElement>(null)
  const [title, rename] = useState(item.filename.replace(/\.(txt|docx|pdf)$/i,''))
  const create = useCreation<Result>(project,path + '/confirm',done)
  const duplicate = preview.duplicate
  const changed = () => setDirty(true)

  function confirm(span: Span, text: string) {
    if (!form.current?.reportValidity()) return
    const data = new FormData(form.current)
    void create.send({
      revision: item.revision, title, case_type: data.get('case_type') || null,
      case_number: data.get('case_number') || null, original_sha256: preview.original_sha256,
      extraction_sha256: preview.extraction_sha256, corrected_text: text === preview.text ? null : text,
      reasoning_start: span.start, reasoning_end: span.end,
    })
  }

  return <div className="columns import">
    <section>
      <div className="line"><h2>{item.filename}</h2>
        <OriginalDownload project={project} path={path+'/original?revision='+item.revision}
          id={item.item_id} hash={preview.original_sha256} />
      </div>
      <form ref={form} onChange={changed} onSubmit={e => e.preventDefault()}>
        <fieldset disabled={create.pending}>
          <label>文书标题<input name="title" required maxLength={200} value={title} onChange={e => rename(e.target.value)} /></label>
          <label>案号（选填）<input name="case_number" maxLength={100} /></label>
          <label>案例类型（选填）<input name="case_type" maxLength={100} /></label>
        </fieldset>
      </form>
      {duplicate && <Existing project={project} id={duplicate.document_version_id} locked={create.pending}
        reuse={() => create.send({ revision: item.revision, reuse_version_id: duplicate.document_version_id })} />}
      <Extracted source={preview} />
    </section>
    <section>
      <h2>核对裁判理由</h2>
      <RangePicker preview={preview} title={title} locked={create.pending} confirm={confirm} changed={changed} cancel={cancel} />
      <CreationStatus action={create} label="确认" />
    </section>
  </div>
}

function Existing({ project, id, reuse, locked }: {
  project: string; id: string; reuse: () => void; locked: boolean
}) {
  const { data,error } = useRead<Frozen>(project,'/documents/'+id)
  return <>
    <small>发现相同原件。可复用已有的冻结正文和范围，或继续校正并单独冻结。</small>
    <ErrorNotice error={error} />
    {data && <details>
      <summary>核对已有版本 · {data.title}</summary>
      <Original document={data} />
      <button disabled={locked} onClick={() => {
        if (window.confirm('复用此版本并放弃本页校正内容？')) reuse()
      }}>复用此版本</button>
    </details>}
  </>
}
