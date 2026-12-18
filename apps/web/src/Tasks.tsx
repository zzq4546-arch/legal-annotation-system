import { ErrorNotice, ListNotice, CreationStatus } from './Feedback'
import { useEffect, useState, useRef } from 'react'
import { Icon } from './Studio'
import { api, useAction, useCreation, useList, type Assignment, type Task, type Work } from './projectApi'
import { Original } from './Documents'
import { useAssignment } from './useAssignment'
import { ReviewPane } from './ReviewPane'
import { ResultNotice } from './Signature'
import { TrialNote } from './TrialReview'
import { stageName } from './reviewApi'
import { Submitted } from './Submit'
import { DraftWorkspace } from './DraftWorkspace'

type Slot = { assignment_id: string; login: string; acknowledged: boolean; revoked: boolean }
type RoundProps = Pick<TaskProps, 'setDirty' | 'canLeave'> & { user: string; id: string; manage: boolean; initial: string }

function selectedWork(items: Work[], selected: string) {
  return items.find(item => item.work_item_id === selected) ?? items[0]
}

function stage(work: Work) {
  if (work.result_id) return '已定稿'
  if (work.paused) return '已暂停'
  return stageName(work.stage)
}

function RoundStatus({ work,project }: { work: Work; project: string }) {
  return <>
    <h2>{work.title}</h2>
    <TrialNote trial_reason={work.trial_reason} />
    <div className="badge">{stage(work)}</div>
    <details className="sources"><summary>轮次与版本编号</summary>
      <small>轮次编号 · {work.work_item_id}</small>
      <small>文书版本 · {work.document_version_id}</small>
      <small>指南版本 · {work.guide_version_id}</small>
    </details>
    {work.result_id && <ResultNotice project={project} id={work.result_id} key={work.result_id} />}
  </>
}

export function Rounds({ id, manage, initial, user, setDirty, canLeave }: RoundProps) {
  const list = useList<Work>(id, '/work-items')
  const [workId,reviewId] = initial.split('/')
  const [selected, select] = useState(workId)
  const [revision, setRevision] = useState(0)
  const current = selectedWork(list.items, selected)

  function refresh() {
    list.refresh()
    setRevision(value => value + 1)
  }

  return <div className="columns rounds">
    <section>
      <div className="line"><h2>{manage ? '任务轮次' : '我主裁的轮次'}</h2>
        <button className="quiet" onClick={() => { if (canLeave()) refresh() }}>刷新轮次</button>
      </div>
      <ListNotice list={list} empty="暂无可查看的轮次。" hint="项目负责人导入文书并创建任务轮次后，会显示在这里。" />
      {list.items.map(item => <button key={item.work_item_id} className="choice"
        aria-pressed={item === current} onClick={() => { if (canLeave()) select(item.work_item_id) }}>
        {item.title}<small>{item.trial_reason && '单人试标 · '}{stage(item)}</small>
      </button>)}
    </section>
    {current && <section key={current.work_item_id} className="reveal">
      <RoundStatus work={current} project={id} />
      {manage && <ManageRound key={current.work_item_id + ':' + revision} id={id} work={current} refresh={refresh} />}
      {current.lead_user_id === user && <ReviewPane key={current.work_item_id + ':' + revision}
        initialReview={reviewId}
        project={id} work={current} refresh={refresh} setDirty={setDirty} canLeave={canLeave} />}
    </section>}
  </div>
}

function ManageRound({ id, work, refresh }: { id: string; work: Work; refresh: () => void }) {
  const [slots, setSlots] = useState<Slot[]>([])
  const [target, setTarget] = useState<Slot>()
  const [reason, setReason] = useState('')
  const path = '/work-items/' + work.work_item_id
  const action = useAction()
  const start = useCreation<Work>(id, path + '/start', refresh)
  useEffect(() => {
    void action.run(async () => setSlots(await api<Slot[]>(id, path + '/slots')))
  }, [id, path])

  function revoke() {
    if (!target) return
    void action.run(async () => {
      await api(id, path + '/slots/' + target.assignment_id + '/revoke', { method: 'POST', data: { reason } })
      refresh()
    })
  }

  return <>
    <strong>指南已确认 {work.read_count} / {requiredReaders(work)}</strong>
    <SlotList slots={slots} busy={action.busy || start.pending}
      choose={slot => { setReason(''); setTarget(slot) }} />
    {target && <form onSubmit={event => { event.preventDefault(); revoke() }}>
      <label>撤销 {target.login} 的原因<input required maxLength={500} value={reason}
        onChange={event => setReason(event.target.value)} /></label>
      <small>撤销后该账号将失去此文书的访问权限，轮次暂停。已有进度保留。</small>
      <div className="actions">
        <button className="danger" disabled={action.busy}>确认撤销</button>
        <button type="button" className="quiet" onClick={() => setTarget(undefined)}>取消</button>
      </div>
    </form>}
    {work.paused && <div role="alert">人员资格或分派不完整，任务已暂停。</div>}
    {!target && <StartButton work={work} start={start} />}
    <ErrorNotice error={action.error} />
  </>
}

type SlotProps = { slots: Slot[]; busy: boolean; choose: (slot: Slot) => void }

function SlotList({ slots, busy, choose }: SlotProps) {
  return <>
    {slots.map(slot => <div className="row line" key={slot.assignment_id}>
      <div>{slot.login}<small>{slot.revoked ? '已撤销' : slot.acknowledged ? '已确认' : '待确认'}</small></div>
      {!slot.revoked && <button className="danger" disabled={busy}
        onClick={() => choose(slot)}>撤销分派</button>}
    </div>)}
  </>
}

function requiredReaders(work: Work) {
  return work.trial_reason ? 1 : 2
}

function StartButton({ work, start }: { work: Work; start: ReturnType<typeof useCreation<Work>> }) {
  if (work.stage !== 'PREPARING') return null
  return <>
    <button disabled={start.pending || work.read_count !== requiredReaders(work) || work.paused} onClick={() => start.send()}>
      启动切分
    </button>
    <CreationStatus action={start} label="启动" />
  </>
}

function nextStep(task: Task) {
  if (task.my_progress.submission_id) return '查看已提交'
  return workStep(task)
}

function workStep(task: Task) {
  if (task.paused) return '任务已暂停'
  if (!task.acknowledged) return '阅读指南'
  if (task.work_item_stage === 'PREPARING') return '待项目负责人启动切分'
  return task.my_progress.state === 'IN_PROGRESS' ? '继续标注' : '领取任务'
}

type TaskProps = {
  id: string
  read: (guide: string) => void
  setDirty: (dirty: boolean) => void
  canLeave: () => boolean
}

type Session = ReturnType<typeof useAssignment>

function editableSource(opened?: Assignment) {
  if (!opened) return
  if (!opened.may_edit || !opened.initial_draft) return
  return { assignment: opened, initial: opened.initial_draft }
}

export function Tasks({ id, read, setDirty, canLeave }: TaskProps) {
  const list = useList<Task>(id, '/assignments')
  const session = useAssignment(id, list.refresh)
  const [editing, setEditing] = useState(false)
  const source = editableSource(session.opened)

  function choose(task?: Task) {
    if (task && !task.acknowledged) return read(task.guide_version_id)
    setEditing(false)
    void session.enter(task)
  }

  function back(stale: boolean) {
    if (!canLeave()) return
    setEditing(false)
    if (stale) session.close()
  }

  // 复核发现新尝试时，工作台保留旧编辑供只读核对。返回任务后再打开新尝试。
  if (editing && source) {
    const { assignment_id, document, guide } = source.assignment
    return <>
      <TrialNote {...source.assignment} />
      <Verification session={session} />
      <DraftWorkspace key={[assignment_id, document.document_version_id, guide.guide_version_id].join('/')}
        {...source} project={id} close={session.close} blocked={session.blocked} setDirty={setDirty}
        back={back} />
    </>
  }

  return <div className="columns task-browser">
    <TaskList list={list} session={session} choose={choose} />
    <Preview id={id} session={session} canEdit={!!source} start={() => { setEditing(true); window.scrollTo(0,0) }} />
  </div>
}

function Verification({ session }: { session: Session }) {
  if (!session.blocked) return null
  return <section>
    {session.busy ? '正在复查任务权限…' : <>
      <ErrorNotice error={session.error} />
      <button onClick={session.recheck}>重新核验任务</button>
    </>}
  </section>
}

const startLabels: Record<string,string> = { SEGMENTING: '开始切分', LABELING: '开始标要素', RELATING: '开始建关系' }

function usePreviewPanel(selected?:string) {
  const panel = useRef<HTMLElement>(null)
  useEffect(()=>{
    if (selected && window.matchMedia('(max-width: 760px)').matches)
      panel.current?.scrollIntoView({block:'start'})
  },[selected])
  return panel
}

function Preview({ id, session, canEdit, start }: { id: string; session: Session; canEdit: boolean; start: () => void }) {
  const selected = session.opened?.assignment_id
  const panel = usePreviewPanel(selected)
  if (session.blocked) return <Verification session={session} />
  const { opened } = session
  return <section className="task-preview reveal" ref={panel} key={selected}>
    <div className="line"><h2>文书原文</h2>
      {canEdit && <button onClick={start}>{startLabels[opened!.my_progress.phase]}<Icon name="进入" size={16}/></button>}
    </div>
    {opened ? <>
      <div className="badge">{stageName(opened.my_progress.phase)} · {opened.guide.version} · 已领取</div>
      <TrialNote {...opened} />
      <StageInfo task={opened} />
      <History key={opened.my_progress.progress_id} task={opened} project={id} />
      <Original document={opened.document} />
    </> : <div className="empty">{session.busy?'正在读取文书…':'请选择任务'}</div>}
  </section>
}

function History({ project, task }: { project: string; task: Assignment }) {
  const [id, choose] = useState(task.my_progress.submission_id ?? '')
  if (!task.history?.length) return null
  return <>
    <label>本人提交记录<select value={id} onChange={e => choose(e.target.value)}>
      <option value="">查看以前的提交</option>
      {task.history.map(h => <option key={h.submission_id} value={h.submission_id}>
        {stageName(h.phase)} · 第 {h.attempt} 次 · {h.submission_id.slice(0, 8)}
      </option>)}
    </select></label>
    {id && <Submitted key={id} id={id} project={project} assignment={task} />}
  </>
}

function StageInfo({ task }: { task: Assignment }) {
  const { return_reason, segment_set_id } = task.my_progress
  return <>
    {return_reason && <strong>退回原因 · {return_reason}</strong>}
    {segment_set_id && <details className="version-list">
      <summary>统一底稿</summary>
      <small>{segment_set_id}</small>
      {task.initial_draft?.graph.spans.map(s => <div key={s.id}>{task.document.text.slice(s.start, s.end)}</div>)}
    </details>}
  </>
}

type ListProps = {
  list: ReturnType<typeof useList<Task>>
  session: Session
  choose: (task?: Task) => void
}

function TaskTitle({task}: {task:Task}) {
  return <div>
    <strong>{task.task_title}</strong>
    <small>{task.trial_reason && '单人试标 · '}{task.document_title!==task.task_title && task.document_title+' · '}{stageName(task.my_progress.phase)} · 第 {task.my_progress.attempt} 次</small>
    {task.trial_feedback && <small>已有校准意见</small>}
  </div>
}

function TaskList({ list, session, choose }: ListProps) {
  const [term,filter] = useState('')
  const visible=list.items.filter(item=>(item.task_title+' '+item.document_title).toLowerCase().includes(term.trim().toLowerCase()))
  return <section>
    <div className="line"><h2>我的任务</h2>
      <button className="quiet" disabled={session.busy} onClick={() => session.close()}>刷新列表</button>
    </div>
    <ListNotice list={list} empty="你目前没有任务。" hint="负责人分派并启动任务后，任务会出现在这里。" />
    {!!list.items.length && <>
      <button disabled={session.busy} onClick={() => choose()}>继续或领取下一条</button>
      <input type="search" aria-label="搜索我的任务" placeholder="搜索任务或文书" value={term} onChange={e=>filter(e.target.value)}/>
      {!visible.length && <small>没有匹配的任务。</small>}
    </>}
    {visible.map(task => <div className="row line" data-assignment={task.assignment_id}
      data-selected={task.assignment_id===session.opened?.assignment_id} key={task.assignment_id}>
      <TaskTitle task={task} />
      <button className="quiet" onClick={() => choose(task)}
        disabled={session.busy || task.paused || (task.acknowledged && task.work_item_stage === 'PREPARING')}>
        {nextStep(task)}
      </button>
    </div>)}
    {!session.opened && <ErrorNotice error={session.error} />}
  </section>
}
