import { useEffect, useState } from 'react'
import { api, useAction, useCreation } from './projectApi'
import { CreationStatus, ErrorNotice } from './Feedback'
import { PracticeReport } from './PracticeReport'
import type { Entry } from './PracticeHistory'

export const topicNames = { SEGMENT: '命题边界', LABEL: '要素分类', DIRECTION: '支持方向' }
export type Topic = keyof typeof topicNames
type Outcome = 'CORRECT' | 'INCORRECT' | 'REVIEW'
type Learner = {
  login: string; eligible: boolean; first: Entry | null; latest: Entry | null
  first_outcomes: Partial<Record<Topic, Outcome>>; latest_outcomes: Partial<Record<Topic, Outcome>>
}
type Progress = {
  example_id: string; followup_of: string | null; roster_revision: string; frozen_roster: boolean
  topics: Topic[]; learners: Learner[]
}
export type Followup = { id: string; title: string; topic: Topic; roster: string; students: string[] }
type Props = { project: string; id: string; title: string; begin: (value: Followup) => void }
const names = { CORRECT: '正确', INCORRECT: '错误', REVIEW: '待复核' }

export function ClassLearning(props: Props) {
  const [open, setOpen] = useState(false)
  return <>
    <button className="quiet" onClick={() => setOpen(!open)}>{open ? '收起学情分析' : '学情分析与补练'}</button>
    {open && <ProgressPanel {...props}/>}
  </>
}

function percentage(n: number, d: number) {
  return d ? n + '/' + d + '（' + new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 }).format(n / d) + '）' : '暂无结果'
}

function ProgressPanel({ project, id, title, begin }: Props) {
  const [data, setData] = useState<Progress>()
  const [selected, select] = useState<Topic>()
  const [filter, setFilter] = useState<Outcome | 'ALL' | 'UNSUBMITTED'>('ALL')
  const [answer, setAnswer] = useState<{ entry: Entry; name: string }>()
  const action = useAction()
  const refresh = () => action.run(async () => setData(await api<Progress>(project, '/examples/' + id + '/learning')))
  useEffect(() => { void refresh() }, [project, id])
  const topic = currentTopic(data?.topics, selected)
  if (!data || !topic) return <Loading busy={action.busy} error={action.error}/>
  const answered = data.learners.filter(row => row.first)
  const right = answered.filter(row => row.first_outcomes[topic] === 'CORRECT')
  const wrong = answered.filter(row => row.first_outcomes[topic] === 'INCORRECT')
  const review = answered.filter(row => row.first_outcomes[topic] === 'REVIEW')
  const eligible = wrong.filter(row => row.eligible)
  const visible = filterLearners(data.learners, topic, filter)
  return <div className="row">
    <div className="line">
      <strong>{panelTitle(data)}</strong>
      <button className="quiet" onClick={refresh} disabled={action.busy}>刷新学情</button>
    </div>
    <RosterNote frozen={data.frozen_roster}/>
    <ErrorNotice error={action.error}/>
    <label>考点<select value={topic} onChange={e => { select(e.target.value as Topic); setAnswer(undefined) }}>
      {data.topics.map(item => <option value={item} key={item}>{topicNames[item]}</option>)}
    </select></label>
    <p>完成率 {percentage(answered.length,data.learners.length)} · 首次错误率 {percentage(wrong.length,right.length + wrong.length)}</p>
    <div className="actions">
      {([['ALL','全部',data.learners.length], ['CORRECT','正确',right.length], ['INCORRECT','错误',wrong.length],
        ['REVIEW','待复核',review.length], ['UNSUBMITTED','未交',data.learners.length - answered.length]] as const)
        .map(([value,label,count]) => <button className="quiet" key={value} aria-pressed={filter === value}
          onClick={() => setFilter(value)}>{label} {count} 人</button>)}
      <FollowupButton action={() => begin({ id, title, topic, roster: data.roster_revision,
        students: eligible.map(row => row.login) })} count={eligible.length}/>
    </div>
    {visible.map(row => <LearnerRow key={row.login} row={row} topic={topic} select={setAnswer}/>)}
    <SelectedAnswer project={project} topic={topic} answer={answer} refresh={refresh}/>
  </div>
}

function currentTopic(topics: Topic[] = [], chosen?: Topic) {
  return topics.find(item => item === chosen) ?? topics[0]
}

type Selected = { entry: Entry; name: string }

function Loading({ busy, error }: { busy: boolean; error: string }) {
  return <>{busy && <p role="status">正在读取学情…</p>}<ErrorNotice error={error}/></>
}

function panelTitle(data: Progress) {
  return data.followup_of ? '补练学情' : '班级学情'
}

function RosterNote({ frozen }: { frozen: boolean }) {
  if (frozen) return null
  return <small>本题由旧版发布，人数根据现有班级成员和历史交卷统计。</small>
}

function FollowupButton({ action, count }: { action: () => void; count: number }) {
  if (!count) return null
  return <button onClick={action}>给首次答错的学生发补练</button>
}

function filterLearners(rows: Learner[], topic: Topic, filter: Outcome | 'ALL' | 'UNSUBMITTED') {
  if (filter === 'ALL') return rows
  if (filter === 'UNSUBMITTED') return rows.filter(row => !row.first)
  return rows.filter(row => row.first_outcomes[topic] === filter)
}

function LearnerRow({ row, topic, select }: { row: Learner; topic: Topic; select: (value: Selected) => void }) {
  const latest = row.latest?.attempt_id === row.first?.attempt_id ? null : row.latest
  const firstOutcome = row.first_outcomes[topic]
  const lastOutcome = row.latest_outcomes[topic]
  return <div className="row line">
    <span>{row.login}{!row.eligible && '（已退班或停用）'} · {firstOutcome ? names[firstOutcome] : '未交卷'}
      <LatestOutcome entry={latest} outcome={lastOutcome}/></span>
    <div className="actions">
      <AnswerButton entry={row.first} label="查看首次答卷" select={entry => select({ entry, name: row.login })}/>
      <AnswerButton entry={latest} label="查看最近重试" select={entry => select({ entry, name: row.login })}/>
    </div>
  </div>
}

function LatestOutcome({ entry, outcome }: { entry: Entry | null; outcome?: Outcome }) {
  return entry && outcome ? ' · 最近重试' + names[outcome] : null
}

function AnswerButton({ entry, label, select }: { entry: Entry | null; label: string; select: (value: Entry) => void }) {
  if (!entry) return null
  return <button className="quiet" onClick={() => select(entry)}>{label}</button>
}

function SelectedAnswer({ project, topic, answer, refresh }: {
  project: string; topic: Topic; answer?: Selected; refresh: () => void
}) {
  if (!answer) return null
  return <div key={answer.entry.attempt_id + topic}>
    <PracticeReport project={project} entry={answer.entry} login={answer.name}/>
    <TopicReview project={project} attempt={answer.entry.attempt_id} topic={topic} refresh={refresh}/>
  </div>
}

function TopicReview({ project, attempt, topic, refresh }: { project: string; attempt: string; topic: Topic; refresh: () => void }) {
  const [saved, setSaved] = useState(false)
  const review = useCreation(project, '/practice-submissions/' + attempt + '/topic-reviews', () => {
    setSaved(true)
    refresh()
  })
  return <>
    <form onSubmit={e => {
      e.preventDefault()
      const data = new FormData(e.currentTarget)
      setSaved(false)
      void review.send({ topic, outcome: data.get('outcome'), reason: data.get('reason') })
    }}>
      <fieldset disabled={review.busy || review.pending}>
        <legend>复核考点 · {topicNames[topic]}</legend>
        <label>评价<select name="outcome"><option value="CORRECT">正确</option><option value="INCORRECT">错误</option></select></label>
        <label>复核理由<textarea name="reason" maxLength={2000} required/></label>
        <button>保存考点评价</button>
      </fieldset>
    </form>
    <CreationStatus action={review} label="考点评价"/>
    {saved && <p role="status">已保存考点评价。</p>}
  </>
}
