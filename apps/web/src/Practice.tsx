import { useEffect, useState } from 'react'
import { AttemptWorkspace } from './AttemptWorkspace'
import { PracticeHistory } from './PracticeHistory'
import { ApiError, message, projectRequest, useList } from './projectApi'
import { ErrorNotice, ListNotice } from './Feedback'
import type { User } from './session'
import { Icon } from './Studio'
import type { SettingsTab } from './SettingsDialog'

export type Example = {
  example_id: string; title: string; opens_at: string; closes_at: string
  retry_limit: number | null
  short_practice?: boolean
  availability: 'UPCOMING' | 'OPEN' | 'CLOSED'
  release_policy: 'AFTER_SUBMISSION' | 'AFTER_CLOSE'
}
export type Material = { text: string; guide_version: string; guide_content: string }
const states = { UPCOMING: '未开放', OPEN: '开放中', CLOSED: '已截止' }

export function ExampleInfo({ item }: { item: Example }) {
  return <div>
    <strong>{item.title}</strong>
    {item.short_practice && <small>支持方向短练</small>}
    <small>{states[item.availability]} · {item.release_policy === 'AFTER_CLOSE' ? '截止后反馈' : '提交后反馈'}</small>
    <small>{item.retry_limit === null ? '不限重试次数' : '允许重试 ' + item.retry_limit + ' 次'}</small>
    <small>{new Date(item.opens_at).toLocaleString()} 至 {new Date(item.closes_at).toLocaleString()}</small>
  </div>
}

export function Reading({ material }: { material: Material }) {
  return <>
    <details><summary>阅读指南 · {material.guide_version}</summary>
      <div className="reading">{material.guide_content}</div>
    </details>
    <div className="reading" aria-label="练习正文">{material.text}</div>
  </>
}

type Props = {
  room: User['classes'][number]; user: User; notice: string; back: () => void; logout: () => void
  onSettings: (tab?: SettingsTab) => void
}

export function Practice({ room, user, notice, back, logout, onSettings }: Props) {
  const list = useList<Example>(null, '/classes/' + room.class_id + '/examples')
  const [selected, select] = useState<Example>()
  const [dirty, setDirty] = useState(false)
  const leave = useLeave(dirty)
  return <main className="workspace">
    <header className="line">
      <span>班级练习 · {room.name}</span>
      <div className="actions practice-actions">{user.login}
        <button className="quiet" data-settings-trigger aria-label="设置" title="设置" onClick={() => onSettings('general')}><Icon name="设置" size={17}/></button>
        <button className="quiet" onClick={() => leave(back)}>返回首页</button>
        <button className="quiet" onClick={() => leave(logout)}>退出登录</button>
      </div>
    </header>
    <ErrorNotice error={notice} />
    <div className="page" key={selected?.example_id ?? 'list'}>{selected
      ? <OpenExample item={selected} setDirty={setDirty} close={() => leave(() => { select(undefined); list.refresh() })} />
      : <section>
        <div className="line"><h2>授课教师 · {room.teacher}</h2>
          <button className="quiet" onClick={list.refresh}>刷新练习</button>
        </div>
        <ListNotice list={list} empty="本班暂无练习。" hint="教师发布练习后，会出现在这里。" />
        {list.items.map(item => <div className="row line" key={item.example_id}>
          <ExampleInfo item={item} />
          <PracticeButton item={item} open={() => select(item)} />
        </div>)}
      </section>}</div>
  </main>
}

function PracticeButton({ item, open }: { item: Example; open: () => void }) {
  if (item.availability === 'UPCOMING') return null
  return <button onClick={open}>{item.availability === 'OPEN' ? '打开练习' : '查看历史'}</button>
}

function useLeave(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  return (go: () => void) => {
    if (!dirty || window.confirm('个人副本还有未保存的修改，离开将丢失这些修改。确定离开吗？')) go()
  }
}

function denied(cause: unknown) {
  return cause instanceof ApiError && [401,403,404].includes(cause.status)
}

function useMaterial(item: Example) {
  const [material, setMaterial] = useState<Material>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (item.availability !== 'OPEN') return
    let current: AbortController | undefined
    let timer: number | undefined
    async function read() {
      current?.abort()
      const control = new AbortController()
      current = control
      try {
        const response = await projectRequest(null, '/examples/' + item.example_id, { signal: control.signal })
        const data = await response.json() as Material
        if (control.signal.aborted) return
        setError('')
        setMaterial(data)
        clearTimeout(timer)
        timer = expiry(item, response, read)
      } catch (cause) {
        if (control.signal.aborted) return
        if (denied(cause)) setMaterial(undefined)
        setError(message(cause))
      }
    }
    void read()
    window.addEventListener('focus', read)
    window.addEventListener('online', read)
    return () => {
      current?.abort()
      clearTimeout(timer)
      window.removeEventListener('focus', read)
      window.removeEventListener('online', read)
    }
  }, [item])
  return { material, error }
}

function expiry(item: Example, response: Response, check: () => void) {
  const date = response.headers.get('date')
  const delay = Date.parse(item.closes_at) - (date ? Date.parse(date) : Date.now())
  return window.setTimeout(check, Math.min(2147483647, Math.max(delay, 1000)))
}

type OpenProps = { item: Example; close: () => void; setDirty: (value: boolean) => void }

function OpenExample({ item, close, setDirty }: OpenProps) {
  const { material, error } = useMaterial(item)
  const [attempt, start] = useState('')
  return <>
    <section>
      <div className="line"><ExampleInfo item={item} />
        <button className="quiet" onClick={close}>返回练习列表</button>
      </div>
      <ErrorNotice error={error} />
      {material && (attempt
        ? <details><summary>查看样例原文与指南</summary><Reading material={material} /></details>
        : <Reading material={material} />)}
    </section>
    {material && attempt
      ? <AttemptWorkspace id={attempt} short={item.short_practice} original={material.text} setDirty={setDirty} done={() => start('')} />
      : <PracticeHistory item={item} canEnter={!!material} start={start} />}
  </>
}
