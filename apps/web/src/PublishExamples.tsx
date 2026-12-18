import { useState } from 'react'
import { api, useAction, useCreation, useList } from './projectApi'
import { ClassFeedback } from './PracticeHistory'
import { CreationStatus, ErrorNotice, ListNotice } from './Feedback'
import { ExampleInfo, Reading, type Example, type Material } from './Practice'

type Room = { class_id: string; name: string }
type Source = { result_id: string; title: string; version_no: number; signed_at: string }
type Batch = { batch_id: string; example_ids: string[] }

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
  const history = useList<Example>(project, '/classes/' + room.class_id + '/examples')
  const [notice, notify] = useState('')
  const create = useCreation<Batch>(project, '/examples', batch => {
    notify('已向「' + room.name + '」发布 ' + batch.example_ids.length + ' 份练习。')
    history.refresh()
  })

  function publish(form: HTMLFormElement) {
    const data = new FormData(form)
    const results = data.getAll('result')
    if (!results.length || results.length > 10) return notify('请勾选 1 至 10 份定稿。')
    if (!window.confirm('将 ' + results.length + ' 份说理正文及指南发布至「' + room.name + '」？发布后快照不可改写。')) return
    notify('')
    void create.send({
      class_id: room.class_id, title: data.get('title'), result_ids: results,
      retry_limit: data.get('retry') ? Number(data.get('retry')) : null,
      opens_at: new Date(String(data.get('open'))).toISOString(),
      closes_at: new Date(String(data.get('close'))).toISOString(), release_policy: data.get('policy'),
    })
  }

  return <div className="columns">
    <section>
      <h2>制作教学样例</h2>
      <small>从已签发定稿中选 1–10 份。请预览并核对正文和指南适合公开给本班。多份按列表顺序编号。</small>
      <form onSubmit={event => { event.preventDefault(); publish(event.currentTarget) }}>
        <fieldset disabled={create.pending}>
          <ListNotice list={sources} empty="暂无已签发定稿。" hint="主裁签发定稿后，可选择它作为练习样例。" />
          {sources.items.map(item => <SourceChoice key={item.result_id} item={item} project={project} />)}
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
          <button>确认发布练习</button>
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
      </article>)}
    </section>
  </div>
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
