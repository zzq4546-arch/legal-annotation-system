import { useEffect, useRef, useState } from 'react'
import { CreationStatus, ErrorNotice, ListNotice } from './Feedback'
import { ApiError, projectRequest, useAction, useCreation, useList } from './projectApi'

type Entry = { result_id: string; title: string; version_no: number }
type Request = { mode: string; prefix: string; result_ids: string[] }
type Job = {
  id: string; created_by: string; created_at: string; request: Request; state: string
  expires_at: string | null; progress: number; failure: string | null; sha256: string | null; size_bytes: number | null
}
type Delivery = {
  actor_id: string; occurred_at: string; filename: string; sha256: string; size_bytes: number
}
const states: Record<string,string> = { QUEUED:'排队中',RUNNING:'生成中',READY:'已生成',FAILED:'生成失败',EXPIRED:'已过期' }
type Props = { project: string; entries: Entry[] }

export function Archives({ project,entries }: Props) {
  const [open, toggle] = useState(false)
  const [history, show] = useState(false)
  return <>
    <div className="actions">
      <button aria-expanded={open} onClick={() => toggle(!open)}>批量归档</button>
      <button className="quiet" aria-expanded={history} onClick={() => show(!history)}>下载记录</button>
    </div>
    {open && <ArchivePanel project={project} entries={entries} />}
    {history && <History project={project} />}
  </>
}

function ArchivePanel({ project,entries }: Props) {
  const jobs = useList<Job>(project,'/exports')
  const pending = jobs.items.some(j => ['QUEUED','RUNNING'].includes(j.state))
  // 自动刷新只更新作业，保留正在选择的定稿及其勾选顺序。
  useEffect(() => {
    if (!pending || jobs.status) return
    const timer = window.setTimeout(jobs.refresh,2000)
    return () => window.clearTimeout(timer)
  },[pending,jobs.items,jobs.status])
  return <section>
    <ArchiveForm project={project} entries={entries} refresh={jobs.refresh} />
    <div className="line"><h2>归档任务</h2><button className="quiet" onClick={jobs.refresh}>刷新归档</button></div>
    <ListNotice list={jobs} empty="项目内尚无归档任务。" hint="创建归档任务并完成核对后，进度会显示在这里。" />
    {jobs.items.map(job => <ArchiveRow key={job.id} project={project} job={job} refresh={jobs.refresh} />)}
  </section>
}

function ArchiveForm({ project,entries,refresh }: Props & { refresh: () => void }) {
  const [ids, select] = useState<string[]>([])
  const [mode, change] = useState('RESEARCH')
  const [prefix, name] = useState('')
  const action = useCreation<Job>(project,'/exports',() => { select([]); refresh() })
  function submit() {
    void action.send({ mode,prefix,result_ids:ids })
  }
  return <form onSubmit={e => { e.preventDefault(); submit() }}>
    <fieldset disabled={action.busy || action.pending}>
      <legend>按勾选顺序打包（{ids.length} / 20）</legend>
      <div className="reading excerpt">
        {entries.map(row => <Pick key={row.result_id} row={row} ids={ids} select={select} />)}
      </div>
      <div className="pair">
        <label>归档类型<select value={mode} onChange={e => change(e.target.value)}>
          <option value="RESEARCH">正式研究包</option><option value="TRAINING">匿名结构训练包</option>
        </select></label>
        <label>文件名前缀<input maxLength={120} value={prefix} placeholder="archive" onChange={e => name(e.target.value)} /></label>
      </div>
      <small>{mode==='RESEARCH'
        ? '包含完整正文、指南原件和签发信息。首次生成成功后，相关轮次将标为已归档。'
        : '将每个区间替换为【片段】，保留偏移映射、标签和关系。请勿在前缀填写个人信息。不会改变轮次状态。'}</small>
      <button disabled={!ids.length}>生成 ZIP</button>
    </fieldset>
    <CreationStatus action={action} label="归档" />
  </form>
}

function Pick({ row,ids,select }: { row: Entry; ids: string[]; select: (ids:string[]) => void }) {
  const id = row.result_id
  const i = ids.indexOf(id)
  return <label className="check"><input type="checkbox" data-result-id={id} checked={i>=0} disabled={i<0 && ids.length>=20}
    onChange={e => select(e.target.checked ? [...ids,id] : ids.filter(item => item!==id))} />
    {i>=0 && (i+1)+' · '}{row.title} · 第 {row.version_no} 版
  </label>
}

function ArchiveRow({ project,job,refresh }: { project: string; job: Job; refresh: () => void }) {
  const action = useCreation<Job>(project,'/exports',refresh)
  const input = job.request
  return <div className="row">
    <strong>{input.prefix} · {input.mode==='RESEARCH' ? '正式研究包' : '匿名结构训练包'}</strong>
    <small>{states[job.state]} · {job.progress} / {input.result_ids.length}</small>
    <details className="meta-details"><summary>归档详情</summary>
      <small>归档编号 {job.id}</small>
      <small>生成者 {job.created_by} · {new Date(job.created_at).toLocaleString()}</small>
      <small>定稿顺序 · {input.result_ids.join('、')}</small>
    </details>
    <Outcome job={job} />
    <div className="actions">
      {job.state==='READY' && <ZipDownload project={project} job={job} />}
      {['FAILED','READY','EXPIRED'].includes(job.state) && <button className="quiet" disabled={action.busy || action.pending}
        onClick={() => action.send(input)}>重新生成</button>}
    </div>
    <CreationStatus action={action} label="重新生成" />
  </div>
}

function Outcome({job}: {job: Job}) {
  return <>
    {job.expires_at && <small>下载有效期至 {new Date(job.expires_at).toLocaleString()}</small>}
    {job.failure && <small role="alert">{job.failure}</small>}
    {job.sha256 && <details className="meta-details"><summary>核对文件摘要</summary><small>{job.size_bytes} 字节 · SHA-256 {job.sha256}</small></details>}
  </>
}

function ZipDownload({ project,job }: { project: string; job: Job }) {
  const action = useAction()
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(),[])
  function download() {
    void action.run(async () => {
      const control = new AbortController()
      request.current = control
      const response = await projectRequest(project,'/exports/'+job.id+'/download',{signal:control.signal})
      const data = await response.arrayBuffer()
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',data))
      const digest = Array.from(hash,x => x.toString(16).padStart(2,'0')).join('')
      if (digest!==job.sha256) throw new ApiError('归档摘要不符，已停止保存。','DIGEST_MISMATCH',409)
      if (!control.signal.aborted) save(new Blob([data]),job.request.prefix+'-'+job.id+'.zip')
    })
  }
  return <>
    <button disabled={action.busy} onClick={download}>下载 ZIP</button>
    <ErrorNotice error={action.error} />
  </>
}

function History({ project }: { project: string }) {
  const list = useList<Delivery>(project,'/downloads')
  return <section>
    <div className="line"><h2>文件发放记录</h2><button className="quiet" onClick={list.refresh}>刷新记录</button></div>
    <ListNotice list={list} empty="暂无发放记录。" hint="完成定稿后，可在「定稿下载」生成并发放归档包。" />
    {list.items.map((row,i) => <div key={i} className="row">
      <strong>{row.filename}</strong>
      <small>下载者 {row.actor_id} · {new Date(row.occurred_at).toLocaleString()}</small>
      <details className="meta-details"><summary>核对文件摘要</summary><small>{row.size_bytes} 字节 · SHA-256 {row.sha256}</small></details>
    </div>)}
  </section>
}

export function save(file: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(file)
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href),1000)
}
