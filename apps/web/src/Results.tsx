import { useEffect, useRef, useState } from 'react'
import { ErrorNotice, ListNotice } from './Feedback'
import { ResultFigures } from './ResultFigures'
import { Archives, save } from './Archives'
import { projectRequest, useAction, useList, type DraftContent } from './projectApi'

type Entry = {
  result_id: string; work_item_id: string; title: string; version_no: number; signed_at: string
}

export function Results({ project }: { project: string }) {
  const list = useList<Entry>(project,'/results')
  return <section>
    <div className="line">
      <h2>已签发定稿</h2>
      <button className="quiet" onClick={list.refresh}>刷新定稿</button>
    </div>
    <details><summary>文件内容</summary><p>JSON 含文书正文、指南版本、裁定图和两份提交的来源映射。Excel 含全文、要素、关系和矩阵。图示可按单元下载。请按项目要求保管文件。</p></details>
    <ListNotice list={list} empty="本项目尚无已签发的定稿。" hint="主裁签署定稿并发布后，可在此下载结果与图示。" />
    <Archives key={project} project={project} entries={list.items} />
    {list.items.map(entry => <Download key={entry.result_id} project={project} entry={entry} />)}
  </section>
}

function Download({ project,entry }: { project: string; entry: Entry }) {
  const action = useAction()
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(),[])
  const [preview, show] = useState<DraftContent>()
  const path = '/results/'+entry.result_id+'/export'
  const name = 'result-'+entry.result_id

  function run(task: (signal: AbortSignal) => Promise<void>) {
    const control = new AbortController()
    request.current = control
    void action.run(() => task(control.signal))
  }

  function download(extension: 'json' | 'xlsx') {
    run(async signal => {
      const url = extension === 'json' ? path : path+'.xlsx'
      const response = await projectRequest(project,url,{signal})
      const file = await response.blob()
      if (!signal.aborted) save(file,name+'.'+extension)
    })
  }

  function toggle() {
    if (preview) return show(undefined)
    run(async signal => {
      const response = await projectRequest(project,path,{signal})
      const { graph, layout }: DraftContent = await response.json()
      if (!signal.aborted) show({graph,layout})
    })
  }

  function picture(unit: string, format: string) {
    run(async signal => {
      const url = '/results/'+entry.result_id+'/figures/'+unit+'/'+format
      const response = await projectRequest(project,url,{signal})
      const file = await response.blob()
      if (!signal.aborted) save(file,name+'-'+unit+'.'+format)
    })
  }
  return <article className="row line">
    <div>
      <strong>{entry.title} · 文书第 {entry.version_no} 版</strong>
      <details>
        <summary>签发于 {new Date(entry.signed_at).toLocaleString()}</summary>
        <small>轮次 {entry.work_item_id}</small>
        <small>定稿编号 {entry.result_id}</small>
      </details>
    </div>
    <div className="actions">
      <button onClick={() => download('json')} disabled={action.busy}>下载 JSON</button>
      <button onClick={() => download('xlsx')} disabled={action.busy}>下载 Excel</button>
      <button className="quiet" onClick={toggle} disabled={action.busy} aria-expanded={!!preview}>
        {preview ? '收起图示' : '预览与下载图示'}
      </button>
      {action.busy && <small role="status">正在准备文件…</small>}
    </div>
    {preview && <ResultFigures value={preview} busy={action.busy} download={picture} />}
    <ErrorNotice error={action.error} />
  </article>
}
