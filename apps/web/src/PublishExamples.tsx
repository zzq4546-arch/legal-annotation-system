import { useEffect, useState } from 'react'
import { api, useAction, useCreation, useList } from './projectApi'
import { ClassFeedback } from './PracticeHistory'
import { ClassLearning, topicNames, type Followup } from './ClassLearning'
import { CreationStatus, ErrorNotice, ListNotice } from './Feedback'
import { ExampleInfo, Reading, type Example, type Material } from './Practice'

type Room = { class_id: string; name: string }
type Source = { result_id: string; title: string; version_no: number; signed_at: string }
type Batch = { batch_id: string; example_ids: string[] }
type Personal = { document_id: string; title: string; revision: number }
type Roster = { revision: string; students: string[] }

export function PublishExamples({ project }: { project: string }) {
  const rooms = useList<Room>(project, '/classes')
  const [id, select] = useState('')
  const room = rooms.items.find(item => item.class_id === id) ?? rooms.items[0]
  return <>
    <section>
      <label>发布班级<select value={room?.class_id ?? ''} onChange={event => select(event.target.value)}>
        {rooms.items.map(item => <option key={item.class_id} value={item.class_id}>{item.name}</option>)}
      </select></label>
      <ListNotice list={rooms} empty="请先在「班级管理」创建班级。" hint="先到「班级管理」创建班级，再回来发布样例。" />
    </section>
    {room && <Publication key={room.class_id} project={project} room={room} />}
  </>
}

function localTime(days: number) {
  const time = new Date()
  time.setDate(time.getDate() + days)
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

function Publication({ project, room }: { project: string; room: Room }) {
  const sources = useList<Source>(project, '/example-sources')
  const personal = useList<Personal>(null, '/personal/documents')
  const history = useList<Example>(project, '/classes/' + room.class_id + '/examples')
  const [notice, notify] = useState('')
  const [followup, setFollowup] = useState<Followup>()
  const [roster, setRoster] = useState<Roster>()
  const rosterAction = useAction()
  function refreshRoster() {
    return rosterAction.run(async () => setRoster(await api<Roster>(project, '/classes/' + room.class_id + '/members')))
  }
  useEffect(() => { void refreshRoster() }, [project, room.class_id])
  const create = useCreation<Batch>(project, '/examples', batch => {
    notify('已向「' + room.name + '」发布 ' + batch.example_ids.length + ' 份练习。')
    history.refresh()
    setFollowup(undefined)
  }, code => {
    if (code === 'ROSTER_CHANGED') { setFollowup(undefined); void refreshRoster() }
  })

  function publish(form: HTMLFormElement, confirmedRoster: Roster) {
    const data = new FormData(form)
    const results = data.getAll('result')
    const topics = followup ? [followup.topic] : data.getAll('topic')
    const recipients = data.getAll('recipient')
    const authored = data.getAll('personal').map(value => personal.items.find(
      item => item.document_id === value)).filter(item => item !== undefined)
    const materialCount = results.length + authored.length
    const error = publicationError(materialCount, topics, recipients)
    if (error) return notify(error)
    if (!window.confirm('向「' + room.name + '」选中的 ' + recipients.length + ' 人发布 ' + materialCount + ' 份练习？')) return
    notify('')
    void create.send({
      ...publicationFields(data), topics, recipients, result_ids: results, class_id: room.class_id,
      ...scheduleRoster(confirmedRoster, followup),
      personal_sources: authored.map(({ document_id, revision }) => ({ document_id, revision })),
    })
  }

  return <div className="columns">
    <section id="practice-publication">
      <PublicationHeading followup={followup}/>
      <small>从已签发定稿或自己保存的标注文书中选 1–10 份，发布时将复制选中的版本。</small>
      <ErrorNotice error={rosterAction.error}/>
      <form onSubmit={event => { event.preventDefault(); if (roster) publish(event.currentTarget, roster) }}>
        <fieldset disabled={create.pending || create.busy}>
          <ListNotice list={sources} empty="暂无已签发定稿。" hint="主裁签发定稿后，可选择它作为练习样例。" />
          {sources.items.map(item => <SourceChoice key={item.result_id} item={item} project={project} />)}
          <PersonalSources documents={personal.items}/>
          <label className="check"><input name="short" type="checkbox"/>支持方向短练（固定给定命题）</label>
          <RecipientFields roster={roster} followup={followup} cancel={() => setFollowup(undefined)}/>
          <label>练习名称<input name="title" maxLength={100} required /></label>
          <label>开放时间<input name="open" type="datetime-local" required defaultValue={localTime(0)} /></label>
          <label>截止时间<input name="close" type="datetime-local" required defaultValue={localTime(7)} /></label>
          <label>反馈时机<select name="policy">
            <option value="AFTER_SUBMISSION">提交后</option>
            <option value="AFTER_CLOSE">截止后</option>
          </select></label>
          <label>允许重试次数<input name="retry" type="number" min={0} max={2147483646} step={1}
            placeholder="留空不限，0 表示只做一次" /></label>
          <small>重试从原文重新开始，不含首次作答。时间按本机时区填写，截止后不能再作答。</small>
          <PublishButton roster={roster}/>
        </fieldset>
      </form>
      <CreationStatus action={create} label="发布" />
      {notice && <div role="status">{notice}</div>}
    </section>
    <section>
      <div className="line"><h2>已发布 · {room.name}</h2>
        <button className="quiet" onClick={history.refresh}>刷新发布记录</button>
      </div>
      <ListNotice list={history} empty="本班尚未发布练习。" hint="选择样例并发布后，学生即可开始练习。" />
      {history.items.map(item => <article key={item.example_id}>
        <ExampleInfo item={item} />
        <ClassFeedback project={project} item={item} />
        <ClassLearning project={project} id={item.example_id} title={item.title} begin={value => {
          setFollowup(value)
          document.getElementById('practice-publication')?.scrollIntoView({ block: 'start' })
        }}/>
      </article>)}
    </section>
  </div>
}

function PublicationHeading({ followup }: { followup?: Followup }) {
  return <h2>{followup ? '发布定向补练' : '制作教学样例'}</h2>
}

function PublishButton({ roster }: { roster?: Roster }) {
  return <button disabled={!roster?.students.length}>确认发布练习</button>
}

function scheduleRoster(roster: Roster, followup?: Followup) {
  return { followup_of: followup?.id, roster_revision: followup?.roster ?? roster.revision }
}

function publicationError(count: number, topics: unknown[], recipients: FormDataEntryValue[]) {
  if (count < 1 || count > 10) return '请勾选 1 至 10 份教学材料。'
  if (!topics.length) return '请至少选择一个考点。'
  if (!recipients.length) return '请至少选择一位接收人。'
  return ''
}

function publicationFields(data: FormData) {
  return {
    short_practice: data.has('short'), title: data.get('title'), retry_limit: data.get('retry') ? Number(data.get('retry')) : null,
    opens_at: new Date(String(data.get('open'))).toISOString(),
    closes_at: new Date(String(data.get('close'))).toISOString(), release_policy: data.get('policy'),
  }
}

function RecipientFields({ roster, followup, cancel }: { roster?: Roster; followup?: Followup; cancel: () => void }) {
  if (followup) return <>
    <p>原题 {followup.title} · {topicNames[followup.topic]}</p>
    <StudentChoices key={followup.id + followup.topic} students={followup.students}/>
    <button className="quiet" type="button" onClick={cancel}>取消补练</button>
  </>
  return <>
    <fieldset>
      <legend>考查知识点</legend>
      {Object.entries(topicNames).map(([key,label]) => <label className="check" key={key}>
        <input type="checkbox" name="topic" value={key} defaultChecked/>{label}</label>)}
    </fieldset>
    <StudentChoices key={roster?.revision} students={roster?.students ?? []}/>
  </>
}

function StudentChoices({ students }: { students: string[] }) {
  if (!students.length) return <p>班级目前没有可选接收人。</p>
  return <fieldset>
    <legend>接收学生</legend>
    {students.map(login => <label className="check" key={login}>
      <input type="checkbox" name="recipient" value={login} defaultChecked/>{login}</label>)}
  </fieldset>
}

function PersonalSources({ documents }: { documents: Personal[] }) {
  if (!documents.length) return null
  return <fieldset>
    <legend>我保存的标注文书</legend>
    {documents.map(doc => <label className="check" key={doc.document_id}>
      <input type="checkbox" name="personal" value={doc.document_id}/>{doc.title} · 第 {doc.revision} 版
    </label>)}
  </fieldset>
}

function SourceChoice({ item, project }: { item: Source; project: string }) {
  const [preview, show] = useState<Material>()
  const action = useAction()
  function toggle() {
    if (preview) return show(undefined)
    void action.run(async () => show(await api<Material>(project, '/example-sources/' + item.result_id)))
  }
  return <div className="row">
    <label className="check"><input type="checkbox" name="result" value={item.result_id} />
      {item.title} · 第 {item.version_no} 版</label>
    <small>签发于 {new Date(item.signed_at).toLocaleString()} · {item.result_id.slice(0, 8)}</small>
    <button className="quiet" type="button" disabled={action.busy} onClick={toggle}>
      {preview ? '收起预览' : '预览练习材料'}
    </button>
    <ErrorNotice error={action.error} />
    {preview && <Reading material={preview} />}
  </div>
}
