import { useState, type ReactNode } from 'react'
import { FirstLesson, Concepts } from './FirstLesson'
import { LessonArt } from './LessonArt'
import { api, useAction } from './projectApi'
import { useDrills, pending, missed, solved, option, type Lesson } from './drills'
import { Icon } from './Studio'
import type { User } from './session'

const menu = ['学习首页', '我的练习', '知识点', '错题回顾']
const icons = ['班级管理','我的任务','标注指南','归档导入']
type Props = { user: User; rooms: ReactNode; projects: ReactNode }

function Feedback({ item, retry }: { item: Lesson; retry: () => void }) {
  const q = item.question
  return <div className="lesson-note" role="status">
    <h3>{solved(item) ? '答对了' : '再看看这道题'}</h3>
    <p>你的选择　{option(q, item.choices.at(-1)!)}</p>
    <p>参考答案　{option(q, q.correct!)}</p>
    <p>{q.explanation}</p>
    <details><summary>查看历次作答（{item.choices.length}）</summary>
      {item.choices.map((choice,i) => <p key={i}>第 {i+1} 次　{option(q, choice)}　{choice === q.correct ? '正确' : '错误'}</p>)}
    </details>
    <button className="quiet" onClick={retry}>重新练习</button>
  </div>
}

function quizHint(error:string, checking:boolean) {
  if (error) return error
  return checking ? '已提交，正在读取解析…' : '提交后可查看解析。重练会保留此前记录。'
}

function ShortQuiz({ item, refresh, back }: { item: Lesson; refresh: () => void; back: () => void }) {
  const [choice, choose] = useState<number>()
  const [editing, edit] = useState(pending(item))
  const [checking, check] = useState(false)
  const action = useAction()
  const q = item.question
  function submit() {
    void action.run(async () => {
      await api(null, '/drills/'+item.id, { method:'POST', data:{ attempt:item.choices.length+1, choice } })
      check(true)
      refresh()
    })
  }
  return <div className="lesson-detail">
    <button className="text-button" disabled={action.busy} onClick={back}><Icon name="返回"/>返回列表</button>
    <h2>{q.title}</h2>
    <div className="lesson-box"><small>阅读材料 · {q.topic}</small><p className="excerpt">{q.material}</p></div>
    <h3>{q.prompt}</h3>
    {editing ? <>
      {[q.a,q.b].map((text,i) => <button key={i} className="quiz-answer" aria-pressed={choice===i}
        disabled={action.busy} onClick={() => choose(i)}>{i===0?'A':'B'}　{text}</button>)}
      <p role="status">{quizHint(action.error,checking)}</p>
      <button className="ink" disabled={choice===undefined || action.busy || checking} onClick={submit}>提交并看解析</button>
    </> : <Feedback item={item} retry={() => edit(true)}/>}
  </div>
}

function Hero({ item, open, trial }: { item?: Lesson; open: (id:string) => void; trial: () => void }) {
  return <div className="lesson-hero">
    <LessonArt/>
    <small>{item ? '课堂短练 · '+item.question.topic : '入门体验 · 不计分'}</small>
    <h2>{item?.question.title ?? '读两句话，找出理由'}</h2>
    <p>{item?.question.prompt ?? '点选原文中的理由和结论，画出第一条论证关系。'}</p>
    <button className="ink" onClick={() => item ? open(item.id) : trial()}>{item ? '开始练习' : '试做原文标注'}<Icon name="进入"/></button>
  </div>
}

function LessonRows({ items, user, open }: { items: Lesson[]; user: User; open: (id:string) => void }) {
  return <>{items.map(item => <div className="lesson-row" key={item.id}>
    <div><strong>{item.question.title}</strong><small>{user.classes.find(r=>r.class_id===item.room)?.name}
     　·　{item.question.topic}　·　{pending(item)?'未作答':solved(item)?'已答对':'待复习'}</small></div>
    <button className="quiet" onClick={()=>open(item.id)}>{pending(item)?'开始练习':'查看解析'}</button>
  </div>)}</>
}

function Completed({ items, open }: { items:Lesson[]; open:(id:string)=>void }) {
  const review = items.filter(x=>!solved(x))
  const first = review[0] ?? items[0]
  return <>
    <h2>我的学习</h2>
    <div className="lesson-hero">
      <LessonArt/>
      <small>课堂短练 · 已完成 {items.length} 道</small>
      <h2>{review.length ? '还有 '+review.length+' 道题值得回看' : '本次短练已全部答对'}</h2>
      <p>{first.question.title} · {first.question.topic}</p>
      <button className="ink" onClick={()=>open(first.id)}>回看解析<Icon name="进入"/></button>
    </div>
  </>
}

function Overview({ items, user, open, trial }: { items: Lesson[]; user: User; open: (id:string)=>void; trial: ()=>void }) {
  const todo = items.filter(pending)
  if (!todo.length && items.length) return <Completed items={items} open={open}/>
  const classroom = user.classes.find(c => c.class_id === todo[0]?.room)
  return <>
    <h2>我的学习</h2>
    <p>{todo.length ? '你有 '+todo.length+' 道课堂短练待完成。' : '先跟着示例做一次标注，熟悉理由和结论的关系。'}</p>
    {classroom && <small>{classroom.name} · {classroom.teacher}</small>}
    <Hero item={todo[0]} open={open} trial={trial}/>
    <LessonRows items={todo.slice(1)} user={user} open={open}/>
  </>
}

function MyLessons({ items, user, open, errors }: { items: Lesson[]; user: User; open: (id:string)=>void; errors:boolean }) {
  const shown = errors ? items.filter(missed) : items
  return <>
    <h2>{errors?'错题回顾':'课堂短练'}</h2>
    {errors && <p>共 {shown.length} 道曾答错，已改正 {shown.filter(solved).length} 道。点击解析可查看每次作答。</p>}
    {!shown.length && <p>暂无对应的短练记录。</p>}
    <LessonRows items={shown} user={user} open={open}/>
  </>
}

export function Learning({ user, rooms, projects }: Props) {
  const [tab, select] = useState(0)
  const [active, open] = useState('')
  const inbox = useDrills<Lesson[]>(null,'/drills')
  const items = inbox.data ?? []
  const item = items.find(x => x.id===active)
  const trial = () => open('trial')
  const back = () => open('')
  const overview = <Overview items={items} user={user} open={open} trial={trial}/>
  const home = arrangeHome(user, projects, overview, rooms)
  const pages = [home, <><MyLessons items={items} user={user} open={open} errors={false}/>{rooms}</>,
    <Concepts trial={trial}/>, <MyLessons items={items} user={user} open={open} errors/>]
  const content = item ? <ShortQuiz key={item.id+':'+item.choices.length} item={item} refresh={inbox.refresh} back={back}/> : pages[tab]
  return <div className="learning">
    <nav aria-label="学习导航">
      <small>工作概览</small>
      {menu.map((name,i)=><button key={name} aria-current={tab===i?'page':undefined} onClick={()=>{back();select(i)}}>
        <Icon name={icons[i]}/>{name}</button>)}
      <button onClick={trial}><Icon name="帮助"/>入门试做</button>
    </nav>
    <div className="learning-body">
      {inbox.error && <div role="alert">{inbox.error} <button onClick={inbox.refresh}>重试</button></div>}
      <Refresh tab={tab} active={active} refresh={inbox.refresh}/>
      {active==='trial' ? <FirstLesson back={()=>{back();select(0)}}/> : content}
    </div>
  </div>
}

function Refresh({tab,active,refresh}:{tab:number;active:string;refresh:()=>void}) {
  if (active || tab===2) return null
  return <button className="text-button inbox-refresh" onClick={refresh}>刷新练习</button>
}

function arrangeHome(user: User, projects: ReactNode, overview: ReactNode, rooms: ReactNode) {
  if (user.classes.length) return <>{overview}{rooms}{projects}</>
  if (user.projects.length) return <>{projects}{overview}</>
  return <>{overview}{projects}</>
}
