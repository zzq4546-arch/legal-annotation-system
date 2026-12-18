import { useRef, useState } from 'react'
import { FilePicker, type FilePickerHandle } from './FilePicker'
import { archivePolicy, extension } from './fileRules'
import { Diagram } from './Diagram'
import { ErrorNotice, ListNotice } from './Feedback'
import { api, useAction, useList, type DraftContent, type Frozen, type GuideRef } from './projectApi'
import { choices, expression } from './relations'

type Entry = { id: string; title: string; source_id: string; source_sha256: string }
type Sample = DraftContent & { document: Frozen; guide: GuideRef; rules: {content: string}; provenance: unknown }
type Row = { source_id: string; title: string; status: string; reason: string; propositions: number; relations: number; options: string[] }
type Report = { id: string | null; digest: string | null; source_sha256: string; items: Row[] }
const states: Record<string,string> = { NEW:'新增', DUPLICATE:'重复', BLOCKED:'阻断', MAPPING:'待映射' }

export function Reimports({ project }: { project: string }) {
  const history = useList<Entry>(project,'/reimports')
  const [sample, show] = useState<Sample>()
  const view = useAction()
  return <>
    <Upload project={project} refresh={history.refresh} />
    <section>
      <h2>历史样本 · 只读</h2>
      <ListNotice list={history} empty="尚未确认导入任何样本。" hint="选择归档包并确认导入后，历史会显示在这里。" />
      {history.items.map(row => <div className="row" key={row.id}>
        <button className="choice quiet" disabled={view.busy} onClick={() => view.run(async () => {
          show(undefined)
          show(await api<Sample>(project,'/reimports/'+row.id))
        })}>{row.title} · 查看样本</button>
        <details className="meta-details"><summary>来源核对</summary><small>来源 {row.source_id} · 文件摘要 {row.source_sha256}</small></details>
      </div>)}
      <ErrorNotice error={view.error} />
    </section>
    {sample && <HistoryDetail key={sample.document.document_version_id} sample={sample} />}
  </>
}

function Mapping({ report,project }: { report?: Report; project: string }) {
  const guides = useList<GuideRef>(project,'/guides')
  return <>
    <label>同版指南（请先在「标注指南」核对正文）<select name="guide" defaultValue="">
      <option value="">暂不选择，先检查旧标签</option>
      {guides.items.map(g => <option key={g.guide_version_id} value={g.guide_version_id}>{g.version}</option>)}
    </select></label>
    <ListNotice list={guides} empty="暂无可选指南，请先发布同版指南。" hint="先到「标注指南」发布版本，再导入归档包。" />
    {report?.items.filter(row => row.options.length).map(row =>
      <label key={row.source_id}>{row.reason}
        <select required name={'mapping.'+row.source_id} defaultValue="">
          <option value="">请人工确认</option>
          {row.options.map(value => <option key={value}>{value}</option>)}
        </select>
      </label>)}
  </>
}

function pack(form: HTMLFormElement) {
  const data = new FormData(form)
  const mapping: Record<string,string> = {}
  for (const [key,value] of Array.from(data.entries())) {
    if (key.startsWith('mapping.')) {
      mapping[key.slice(8)] = String(value)
      data.delete(key)
    }
  }
  data.set('choices',JSON.stringify(mapping))
  return data
}

function preflightLabel(busy: boolean) {
  return busy ? '预检中…' : '开始预检'
}

function Upload({ project, refresh }: { project: string; refresh: () => void }) {
  const [report, setReport] = useState<Report>()
  const [legacy, setLegacy] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [fileError, setFileError] = useState('')
  const picker = useRef<FilePickerHandle>(null)
  const [notice, inform] = useState('')
  const action = useAction()
  function reset() {
    setReport(undefined)
    inform('')
    action.clear()
  }
  async function commit(value: Report) {
    const ids = await api<string[]>(project,'/reimports/'+value.id+'/commit',{method:'POST',data:{digest:value.digest}})
    setReport(undefined)
    inform('已导入 '+ids.length+' 份只读历史样本。')
    refresh()
  }
  const locked = action.busy || Boolean(report?.id)
  function chooseFiles(next: File[]) {
    reset()
    setFiles(next)
    setFileError('')
    setLegacy(extension(next[0]?.name ?? '') === 'json')
  }
  function submit(form: HTMLFormElement) {
    if (!files.length) {
      setFileError('请选择文件')
      picker.current?.focus()
      return
    }
    const data = pack(form)
    data.delete('file')
    data.append('file', files[0], files[0].name)
    reset()
    void action.run(async () => setReport(await api<Report>(project,'/reimports/preflight',{method:'POST',data})))
  }
  return <section>
    <h2>归档导入</h2>
    <p className="page-lead">导入已签发的研究包，或迁移旧版样例。</p>
    <form noValidate onSubmit={event => { event.preventDefault(); submit(event.currentTarget) }}>
      <FilePicker ref={picker} name="file" label="归档文件" buttonLabel="选择归档文件" policy={archivePolicy}
        value={files} onChange={chooseFiles} disabled={action.busy} error={fileError}
        onClearError={() => setFileError('')}/>
      {legacy && <fieldset disabled={locked}>
        <Mapping report={report} project={project} />
      </fieldset>}
      <div className="actions">
        <button disabled={locked}>{preflightLabel(action.busy)}</button>
        <button hidden={!report} type="button" className="quiet" disabled={action.busy} onClick={reset}>重置预检</button>
      </div>
    </form>
    <ErrorNotice error={action.error} />
    {notice && <small role="status">{notice}</small>}
    {report && <Summary report={report} busy={action.busy} commit={() => action.run(() => commit(report))} />}
  </section>
}

function Summary({ report,busy,commit }: { report: Report; busy: boolean; commit: () => void }) {
  return <div>
    <div className="actions">{Object.entries(states).map(([key,name]) =>
      <strong key={key}>{name} {report.items.filter(i => i.status===key).length}</strong>)}</div>
    <details className="meta-details"><summary>核对文件摘要</summary><small>SHA-256 · {report.source_sha256}</small></details>
    {report.items.map((r,i) => <p key={i} className="row">
      <b>{states[r.status]} · {r.title || r.source_id}</b>　{r.reason}
      {r.title && <small>{r.source_id} · {r.propositions} 命题 · {r.relations} 关系</small>}
    </p>)}
    {report.id && <button disabled={busy} onClick={commit}>确认导入新增样本</button>}
  </div>
}

function HistoryDetail({ sample }: { sample: Sample }) {
  const {document,graph,guide,rules} = sample
  const index = choices(graph)
  return <section>
    <h2>{document.title} · 历史核对</h2>
    <small>{document.metadata.case_type} · 正文 {document.text.length} 字 · 指南 {guide.version}</small>
    <details className="meta-details"><summary>核对信息</summary><small>指南摘要 · {guide.rules_sha256}</small></details>
    <details><summary>指南正文</summary><div className="reading">{rules.content}</div></details>
    <div className="reading">{document.text}</div>
    <details><summary>区间与关系明细</summary>
      {graph.spans.map(s => <p key={s.id}>{index.get(s.id)?.name} [{s.start}, {s.end}) · {s.label}　{document.text.slice(s.start,s.end)}</p>)}
      {graph.relations.map(r => <p key={r.id}>{index.get(r.id)?.name} · {expression(r.id,index)}</p>)}
    </details>
    <Diagram source={document} value={sample} />
    <details><summary>来源记录</summary><div className="reading">{JSON.stringify(sample.provenance,null,2)}</div></details>
  </section>
}
