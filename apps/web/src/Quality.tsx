import { useState } from 'react'
import { ListNotice } from './Feedback'
import { useList } from './projectApi'
import { stageName } from './reviewApi'

type Score = {
  phase: string; review_id: string | null; metric_version: string; matched: number; denominator: number
  basic: number | null; differences: Record<string,number>
}
type Round = {
  task_id: string; work_item_id: string; title: string; guide_version_id: string; version: string; stage: string
  trial: boolean; paused: boolean; calibrated: boolean; feedback: string | null; scores: Score[]
}
type Open = (work: string, review?: string) => void
const phases: Record<string,string> = { SEGMENTING:'切分', LABELING:'要素', RELATING:'关系' }
const names: Record<string,string> = {
  BOUNDARY:'未匹配区间', LABEL:'标签', KIND:'命题性质', UNIT:'单元', DIRECTION:'反向关系项', MISSING:'单侧关系项',
}

function rate(score: Score) {
  if (!score.denominator) return '无可比关系'
  return score.matched+'/'+score.denominator+' · '+(100*score.matched/score.denominator).toFixed(2)+'%'
}

function differences(score: Score) {
  return Object.entries(score.differences).filter(([,n]) => n>0)
    .map(([key,n]) => names[key]+' '+n).join(' · ') || '无分歧'
}

function Research({ rows,phase,open }: { rows: Round[]; phase: string; open: Open }) {
  const samples = rows.flatMap(row => row.scores.filter(s => s.phase===phase).map(score => ({row,score})))
  const comparable = samples.filter(s => s.score.denominator>0)
  const disputed = comparable.filter(s => Object.values(s.score.differences).some(n => n>0))
  return <section>
    <h2>双人研究 · {phases[phase]}</h2>
    <div className="actions">
      <strong>可比样本 {comparable.length} 份</strong>
      <span>有分歧 {disputed.length} 份</span>
      <span>无可比项 {samples.length-comparable.length} 份</span>
      <span>未收齐或暂停 {rows.length-samples.length} 份</span>
    </div>
    <details><summary>统计口径</summary><p>每份样本为同一轮次两席的有效提交。切分按完整区间匹配，要素按具体标签，关系按交并比。基础类型和分歧提示仅供反馈。</p></details>
    {!samples.length && <div className="empty">数据不足，当前筛选下尚无有效双人审查。</div>}
    {samples.map(({row,score}) => <div key={row.work_item_id} className="line row">
      <div><strong>{row.title}</strong><small title={score.metric_version + ' · ' + row.work_item_id}>{row.version}</small></div>
      <div><b>{rate(score)}</b>
        {score.basic!==null && <small>基础类型相同 {score.basic}/{score.denominator}</small>}
        {score.denominator>0 && <small>{differences(score)}</small>}
      </div>
      {score.review_id && <button className="quiet" onClick={() => open(row.work_item_id,score.review_id!)}>查看审查样本</button>}
    </div>)}
  </section>
}

function Trials({ rows,open }: { rows: Round[]; open: Open }) {
  return <section>
    <h2>单人试标与校准 · {rows.length} 份</h2>
    {rows.map(row => <div key={row.work_item_id} className="row">
      <div className="line"><strong>{row.title} · {row.version}</strong>
        <button className="quiet" onClick={() => open(row.work_item_id)}>查看试标轮次</button>
      </div>
      <small>{row.paused ? '已暂停' : stageName(row.stage)} · {row.calibrated ? '已校准' : '待校准'}</small>
      {row.feedback && <p>{row.feedback}</p>}
    </div>)}
  </section>
}

function Filter({ label,options,value,select }: {
  label: string; options: Map<string,string>; value: string; select: (value: string) => void
}) {
  return <label>{label}<select value={value} onChange={e => select(e.target.value)}>
    {Array.from(options,([key,title]) => <option key={key} value={key}>{title}</option>)}
  </select></label>
}

export function Quality({ project,open }: { project: string; open: Open }) {
  const list = useList<Round>(project,'/quality')
  const [guide, choose] = useState('')
  const [task, select] = useState('')
  const [phase, change] = useState('SEGMENTING')
  const guides = new Map([['','全部指南']])
  const tasks = new Map([['','全部任务']])
  list.items.forEach(r => guides.set(r.guide_version_id,r.version))
  const pool = list.items.filter(r => !guide || guide===r.guide_version_id)
  pool.forEach(r => tasks.set(r.task_id,r.title+' · '+r.version))
  const rows = pool.filter(r => !task || task===r.task_id)
  return <>
    <section>
      <div className="line"><h2>质量看板</h2><button onClick={list.refresh} className="quiet">刷新看板</button></div>
      <div className="pair">
        <Filter label="筛选指南" value={guide} options={guides} select={id => { choose(id); select('') }} />
        <Filter label="筛选任务" value={task} options={tasks} select={select} />
      </div>
      <div className="actions">{Object.entries(phases).map(([key,label]) =>
        <button key={key} aria-pressed={key===phase} onClick={() => change(key)}>{label}</button>)}</div>
      <ListNotice list={list} empty="暂无可查看的任务。" hint="项目负责人创建任务轮次并启动后，这里会显示质量结果。" />
    </section>
    {!list.status && <>
      <Research rows={rows.filter(r => !r.trial)} phase={phase} open={open} />
      <Trials rows={rows.filter(r => r.trial)} open={open} />
    </>}
  </>
}
