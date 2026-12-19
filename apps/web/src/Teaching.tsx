import { useState } from 'react'
import { api, useAction, useList } from './projectApi'
import { ListNotice } from './Feedback'
import { useDrills, option, type Mark, type Question, type Report } from './drills'

type Room = { class_id: string; name: string }
type Context = { project: string; publish: boolean }
type Group = { q: Question; marks: Mark[] }

function Status({ error, retry }: { error: string; retry: () => void }) {
  if (!error) return <p role="status">正在读取班级…</p>
  return <p role="alert">{error} <button className="quiet" onClick={retry}>重新读取</button></p>
}

export function Teaching({initial,manage,...props}: Context & {initial:string;manage:()=>void}) {
  const rooms = useList<Room>(props.project,'/classes')
  const [room, select] = useState(initial)
  const current = rooms.items.find(x=>x.class_id===room) ?? rooms.items[0]
  return <section className="teaching">
    <div className="lesson-line">
      <h2>学情分析</h2>
      <div className="lesson-buttons"><button className="quiet" onClick={manage}>管理班级与名单</button>
      {current && <label>教学班级<select value={current.class_id} onChange={e=>select(e.target.value)}>
        {rooms.items.map(r=><option key={r.class_id} value={r.class_id}>{r.name}</option>)}
      </select></label>}</div>
    </div>
    <ListNotice list={rooms} empty="还没有教学班。" hint="请先到班级管理创建班级，添加学生。"/>
    {current && <ClassReport key={current.class_id} {...props} room={current.class_id}/>}
  </section>
}

function ClassReport({ project, publish, room }: Context & { room: string }) {
  const root = '/classes/'+room
  const report = useDrills<Report>(project,root+'/drills')
  const roster = useDrills<{students:string[]}>(project,root+'/members')
  function refresh() { report.refresh(); roster.refresh() }
  if (!report.data || !roster.data) return <Status error={report.error || roster.error} retry={refresh}/>
  return <Dashboard project={project} path={root+'/drills'} publish={publish} report={report.data}
    students={roster.data.students} refresh={refresh}/>
}

type Props = Context & { report: Report; students:string[]; path:string; refresh:()=>void }
const incorrect = (group:Group) => group.marks.filter(m=>m.first!==null && m.first!==group.q.correct)
const answered = (group:Group) => group.marks.filter(m=>m.first!==null)

function Dashboard(props: Props) {
  const { report, students, publish, refresh } = props
  const [topic, select] = useState('support-1')
  const [plan, planFor] = useState<{ q:Question; names:string[] }>()
  const [notice, notify] = useState('')
  const topics = report.questions.filter(q=>q.follow_up)
  const groups = report.questions.map(q=>({ q, marks:report.marks.filter(m=>m.question===q.id) }))
  const main = groups.find(g=>g.q.id===topic)!
  const next = groups.find(g=>g.q.id===main.q.follow_up)!
  function start(group: Group, names:string[]) {
    const available = names.filter(name=>!group.marks.some(m=>m.login===name))
    planFor({q:group.q, names:available.slice(0,500)})
    notify('')
  }
  function sent(count:number) {
    notify('已确认 '+count+' 人收到练习。同一学生不会重复收到同一题。')
    planFor(undefined)
    refresh()
  }
  if (plan) return <Dispatch {...props} plan={plan} cancel={()=>planFor(undefined)} sent={sent}/>
  return <>
    <p>课堂短练 · 首次交卷按人统计，重练保留首次记录。未交不算答错。</p>
    <div className="lesson-line">
      <div className="lesson-buttons">{topics.map(q=><button aria-pressed={topic===q.id} key={q.id}
        onClick={()=>{select(q.id);notify('')}}>{q.topic}</button>)}</div>
      <button className="quiet" onClick={()=>{notify('');refresh()}}>刷新学情</button>
    </div>
    {notice && <p className="lesson-note" role="status">{notice}</p>}
    <h3>{main.q.title}</h3>
    <div className="lesson-stats">
      <div>已交 / 应交<strong>{answered(main).length} / {main.marks.length}</strong></div>
      <div>首次答错<strong>{incorrect(main).length} 人</strong></div>
      <div>补练已交 / 已发<strong>{answered(next).length} / {next.marks.length}</strong></div>
      <div>补练首次答对<strong>{answered(next).length-incorrect(next).length} 人</strong></div>
    </div>
    {publish && <PublishActions main={main} next={next} students={students} start={start}/>}
    {!students.length && <p>请先在班级管理中添加学生。</p>}
    <Evidence main={main} next={next}/>
  </>
}

function answerText(mark: Mark | undefined, q: Question) {
  if (!mark) return '未分派'
  if (mark.first===null) return '未交'
  if (mark.first===q.correct) return '首次正确'
  return mark.latest===q.correct?'首次答错，已改正':'首次答错'
}

function Evidence({main,next}:{main:Group; next:Group}) {
  const names = new Set([...main.marks,...next.marks].map(m=>m.login))
  if (!names.size) return <p>这组题还没有分派记录。</p>
  return <>
    <h3>逐人核对</h3>
    <p>原题 · {main.q.material}</p>
    {next.marks.length>0 && <p>补练 · {next.q.material}</p>}
    {[...names].map(name=><details className="lesson-evidence" key={name}>
      <summary>{name}　原题{answerText(main.marks.find(m=>m.login===name),main.q)}　·　补练{answerText(next.marks.find(m=>m.login===name),next.q)}</summary>
      <Answer group={main} name={name}/><Answer group={next} name={name}/>
    </details>)}
  </>
}

function Answer({group,name}:{group:Group; name:string}) {
  const m = group.marks.find(row=>row.login===name)
  if (!m || m.first===null || m.latest===null) return null
  return <div className="lesson-note">
    <strong>{group.q.title} · {m.attempts} 次作答</strong>
    <p>首次选择　{option(group.q,m.first)}</p>
    <p>最近选择　{option(group.q,m.latest)}</p>
    <p>参考解析　{group.q.explanation}</p>
  </div>
}

type DispatchProps = Props & { plan:{q:Question; names:string[]}; cancel:()=>void; sent:(n:number)=>void }

function DispatchActions({preview,busy,count,toggle,submit}:{
  preview:boolean; busy:boolean; count:number; toggle:()=>void; submit:()=>void
}) {
  return <div className="lesson-line">
    <button className="quiet" disabled={busy} onClick={toggle}>{preview?'修改名单':'取消'}</button>
    <button className="ink" disabled={busy || count===0 || count>500} onClick={submit}>
      {preview?'确认发布':'预览练习'}（{count} 人）
    </button>
  </div>
}

function Dispatch({project,path,report,students,plan,cancel,sent}:DispatchProps) {
  const [names,set] = useState(plan.names)
  const [preview,show] = useState(false)
  const action = useAction()
  const q = plan.q
  const sentTo = new Set(report.marks.filter(m=>m.question===q.id).map(m=>m.login))
  const recipients = names.filter(n=>students.includes(n) && !sentTo.has(n))
  function submit() {
    void action.run(async()=>{
      await api(project,path,{method:'POST',data:{question:q.id,students:recipients}})
      sent(recipients.length)
    })
  }
  return <div className="lesson-box">
    <h3>{preview?'确认发布':'选择接收学生'} · {q.title}</h3>
    <p>{q.follow_up?'默认选择还未收到此题的学生。':'默认勾选原题首次答错的学生，可调整名单。'}每次最多 500 人。</p>
    {preview ? <><p>接收人　{recipients.join('、')}</p>
      <div className="lesson-note"><p>{q.material}</p><strong>{q.prompt}</strong><p>A　{q.a}</p><p>B　{q.b}</p></div>
      <p>立即开放，提交后显示解析，不限重练次数，无截止时间。</p></> :
      students.map(n=><label key={n} className="drill-person"><input type="checkbox" disabled={sentTo.has(n)}
        checked={recipients.includes(n)} onChange={e=>set(e.target.checked?[...names,n]:names.filter(x=>x!==n))}/>
        {n} {sentTo.has(n) && '· 已收到'}</label>)}
    {action.error && <p role="alert">{action.error}</p>}
    <DispatchActions preview={preview} busy={action.busy} count={recipients.length}
      toggle={()=>preview?show(false):cancel()} submit={()=>preview?submit():show(true)}/>
  </div>
}

function PublishActions({main,next,students,start}: {
  main:Group; next:Group; students:string[]; start:(g:Group,names:string[])=>void
}) {
    return <div className="lesson-buttons">
      {main.marks.length<students.length && <button className="ink" onClick={()=>start(main,students)}>发布课堂短练</button>}
      {main.marks.length>0 && next.marks.length<students.length &&
        <button className="ink" onClick={()=>start(next,incorrect(main).map(m=>m.login))}>选择补练学生</button>}
    </div>
}
