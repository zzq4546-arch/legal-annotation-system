import { useState } from 'react'
import { api, useAction, useList } from './projectApi'
import { ErrorNotice, ListNotice } from './Feedback'
import { PracticeReport } from './PracticeReport'
import type { Example } from './Practice'

export type Entry = {
  attempt_id: string; attempt_no: number; submitted_at: string | null; manual_only: boolean; released: boolean
}
type Student = { login: string; attempt: Entry; needs_reply: boolean }
type Props = { item: Example; canEnter: boolean; start: (id: string) => void }

function exhausted(item: Example, entry: Entry) {
  return item.retry_limit !== null && entry.attempt_no > item.retry_limit
}

function Begin({ item, start, latest }: Pick<Props,'item' | 'start'> & { latest?: Entry }) {
  const action = useAction()
  const retry = latest?.submitted_at
  if (retry && exhausted(item, latest)) {
    return <small>已达到本题重试次数上限。</small>
  }
  const path = retry ? '/attempts/' + latest.attempt_id + '/retry' : '/examples/' + item.example_id + '/attempts'
  return <>
    <button disabled={action.busy} onClick={() => action.run(async () => {
      start((await api<{ attempt_id: string }>(null, path, { method: 'POST' })).attempt_id)
    })}>{retry ? '重新练习' : '开始或继续练习'}</button>
    <ErrorNotice error={action.error} />
  </>
}

function AttemptInfo({ entry }: { entry: Entry }) {
  return <div>
    <strong>第 {entry.attempt_no} 次 · {entry.submitted_at ? '已提交' : '草稿'}</strong>
    {entry.submitted_at && <small>{new Date(entry.submitted_at).toLocaleString()} ·
      {entry.released ? '已开放反馈' : '截止后开放反馈'}</small>}
    {entry.manual_only && <small>需人工反馈</small>}
  </div>
}

export function PracticeHistory(props: Props) {
  const list = useList<Entry>(null, '/examples/' + props.item.example_id + '/history')
  const [selected, select] = useState<Entry>()
  return <section>
    <div className="line"><h2>练习历史</h2>
      <button className="quiet" onClick={() => { select(undefined); list.refresh() }}>刷新历史</button>
    </div>
    {props.canEnter && !list.status && <Begin {...props} latest={list.items[0]} />}
    <ListNotice list={list} empty="暂无练习记录。" hint="完成一次练习并交卷后，可在这里回看记录。" />
    {list.items.map(entry => <div className="row line" key={entry.attempt_id}>
      <AttemptInfo entry={entry} />
      {entry.submitted_at && <button onClick={() => select(entry)}>{entry.released ? '查看反馈' : '回看答卷'}</button>}
    </div>)}
    {selected && <PracticeReport project={null} entry={selected} key={selected.attempt_id} />}
  </section>
}

type ClassProps = { project: string; item: Example }

export function ClassFeedback(props: ClassProps) {
  const [opened, show] = useState(false)
  return <>
    <button className="quiet" onClick={() => show(!opened)}>{opened ? '收起班级反馈' : '查看班级反馈'}</button>
    {opened && <Submissions {...props} />}
  </>
}

function Submissions({ project, item }: ClassProps) {
  const list = useList<Student>(project, '/examples/' + item.example_id + '/submissions')
  const [selected, select] = useState<Student>()
  return <>
    <div className="line"><strong>已交卷 · {list.items.length} 份</strong>
      <button className="quiet" onClick={() => { select(undefined); list.refresh() }}>刷新交卷列表</button>
    </div>
    <ListNotice list={list} empty="暂无交卷。" hint="当前还没有交卷记录。" />
    {list.items.map(row => <div className="row line" key={row.attempt.attempt_id}>
      <strong>{row.login}{row.needs_reply && ' · 待复核'}</strong>
      <AttemptInfo entry={row.attempt} />
      <button onClick={() => select(row)}>查看答卷</button>
    </div>)}
    {selected && <PracticeReport key={selected.attempt.attempt_id} project={project}
      entry={selected.attempt} login={selected.login} changed={list.refresh} />}
  </>
}
