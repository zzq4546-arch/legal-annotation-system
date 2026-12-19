import { useEffect, useState } from 'react'
import { CreationStatus, ErrorNotice, ListNotice } from './Feedback'
import { api, message, useAction, useCreation, useList } from './projectApi'

type Classroom = { class_id: string; name: string }
type Roster = { revision: string; students: string[] }

export function Classes({ project, teach }: { project: string; teach: (room:string)=>void }) {
  const list = useList<Classroom>(project, '/classes')
  const [selected, select] = useState('')
  const [name, setName] = useState('')
  const current = list.items.find(item => item.class_id === selected) ?? list.items[0]
  const create = useCreation<Classroom>(project, '/classes', item => {
    setName('')
    select(item.class_id)
    list.refresh()
  })

  return (
    <div className="columns">
      <section>
        <div className="line">
          <h2>我创建的班级</h2>
          <button className="quiet" onClick={list.refresh}>刷新班级</button>
        </div>
        <form onSubmit={event => { event.preventDefault(); void create.send({ name }) }}>
          <label>班级名称<input required maxLength={100} value={name} disabled={create.pending}
            placeholder="例如 2026 秋季一班" onChange={event => setName(event.target.value)} /></label>
          <button disabled={create.pending}>创建班级</button>
        </form>
        <CreationStatus action={create} label="建班" />
        <ListNotice list={list} empty="创建班级后，就可以添加学生。" hint="填写名称并点击“创建班级”，然后添加学生。" />
        {list.items.map(item => <button key={item.class_id} className="choice"
          aria-pressed={current.class_id === item.class_id} onClick={() => select(item.class_id)}>
          {item.name}
        </button>)}
      </section>
      {current && <ClassMembers key={current.class_id} project={project} room={current} teach={teach} />}
    </div>
  )
}

function ClassMembers({ project, room, teach }: { project: string; room: Classroom; teach:(room:string)=>void }) {
  const path = '/classes/' + room.class_id + '/members'
  const [roster, setRoster] = useState<Roster>()
  const [loadError, setLoadError] = useState('')
  const [refresh, reload] = useState(0)
  const [login, setLogin] = useState('')
  const [notice, notify] = useState('')
  const action = useAction()

  useEffect(() => {
    const controller = new AbortController()
    api<Roster>(project, path, { signal: controller.signal }).then(setRoster).catch(error => {
      if (!controller.signal.aborted) setLoadError(message(error))
    })
    return () => controller.abort()
  }, [project, path, refresh])

  function refreshRoster() {
    setRoster(undefined)
    setLoadError('')
    action.clear()
    notify('')
    reload(n => n + 1)
  }

  function change(account: string, enrolled: boolean) {
    if (!roster) return
    if (!enrolled && !window.confirm('确认将 ' + account + ' 移出「' + room.name + '」？')) return
    notify('')
    const data = { login: account, enrolled, revision: roster.revision }
    void action.run(async () => {
      const next = await api<Roster>(project, path, { method: 'PUT', data })
      setRoster(next)
      if (enrolled) setLogin('')
      notify(account + (enrolled ? ' 已在本班名单中。' : ' 已移出本班。'))
    })
  }

  return (
    <section>
      <div className="line">
        <h2>{room.name}</h2>
        <button className="quiet" disabled={action.busy} onClick={refreshRoster}>刷新名单</button>
      </div>
      <ErrorNotice error={loadError} />
      {roster && <>
        <form onSubmit={event => { event.preventDefault(); change(login, true) }}>
          <label>学生账号<input required maxLength={120} value={login} disabled={action.busy}
            placeholder="输入已有账号的完整名称" onChange={event => setLogin(event.target.value)} /></label>
          <button disabled={action.busy}>添加学生</button>
        </form>
        {notice && <div role="status">{notice}</div>}
        <ErrorNotice error={action.error} />
        <div className="lesson-line">
          <strong>学生名单（{roster.students.length}）</strong>
          <button className="quiet" onClick={()=>teach(room.class_id)}>查看本班学情与短练</button>
        </div>
        {roster.students.map(student => <div key={student} className="row line">
          <span>{student}</span>
          <button className="danger" disabled={action.busy}
            onClick={() => change(student, false)}>移出班级</button>
        </div>)}
      </>}
    </section>
  )
}
