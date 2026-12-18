import { ListNotice, ErrorNotice } from './Feedback'
import { useEffect, useRef, useState } from 'react'
import { FilePicker, type FilePickerHandle } from './FilePicker'
import { guidePolicy } from './fileRules'
import { api, labels, message, useAction, useList, type Guide, type GuideRef, type Member } from './projectApi'

const roles = ['MANAGE_WORK', 'ANNOTATE', 'LEAD_REVIEW', 'EXPORT', 'TEACH', 'PUBLISH_EXAMPLES']

function confirmRevoke(login: string) {
  return window.confirm('撤销 ' + login + ' 的全部项目权限？该账号需要重新登录。')
}

function permissions(form: FormData, member: Member | undefined, revoke: boolean) {
  return {
    login: String(form.get('login')),
    previous: member?.capabilities ?? [],
    capabilities: revoke ? [] : form.getAll('role'),
  }
}

export function Members({ id }: { id: string }) {
  const list = useList<Member>(id, '/members')
  const [editing, edit] = useState<Member>()
  const [notice, notify] = useState('')
  const action = useAction()

  function select(member?: Member) {
    edit(member)
    action.clear()
    notify('')
  }

  function save(element: HTMLFormElement, revoke = false) {
    const form = new FormData(element)
    const login = String(form.get('login'))
    if (revoke && !confirmRevoke(login)) return
    const data = permissions(form, editing, revoke)
    if (!revoke && !data.capabilities.length) return notify('请至少勾选一项能力。')
    void action.run(async () => {
      await api(id, '/members', { method: 'PUT', data })
      element.reset()
      edit(undefined)
      notify(login + (revoke ? ' 的权限已撤销。' : ' 的权限已保存。'))
      list.refresh()
      window.dispatchEvent(new Event('focus'))
    })
  }

  return (
    <div className="columns">
      <section>
        <div className="line">
          <h2>项目成员</h2>
          <button className="quiet" onClick={() => { select(); list.refresh() }}>刷新成员</button>
        </div>
        <ListNotice list={list} empty="暂无成员。" hint="项目负责人可通过上方表单邀请成员并设置权限。" />
        {list.items.map(member => (
          <div className="row line" key={member.user_id}>
            <div><strong>{member.login}</strong><small>{member.capabilities.map(key => labels[key]).join('、')}</small></div>
            <button className="quiet" disabled={action.busy} onClick={() => select(member)}>调整权限</button>
          </div>
        ))}
      </section>
      <section>
        <h2>{editing ? '调整成员权限' : '添加成员'}</h2>
        <form key={editing?.user_id ?? 'new'}
          onSubmit={event => { event.preventDefault(); save(event.currentTarget) }}>
          <label>账号<input name="login" required maxLength={120} readOnly={!!editing}
            defaultValue={editing?.login} placeholder="输入已有账号的完整名称" /></label>
          {roles.map(key => <label key={key} className="check">
            <input name="role" type="checkbox" value={key}
              defaultChecked={editing?.capabilities.includes(key)} />{labels[key]}
          </label>)}
          <details className="meta-details"><summary>权限说明</summary><p>发布样例需同时勾选管理班级。导出权限可下载本项目全部定稿，含文书正文。降权后该账号需重新登录，项目需保留一位负责人。</p></details>
          <div className="actions">
            <button disabled={action.busy}>保存权限</button>
            {editing && <>
              <button type="button" className="quiet" onClick={() => select()}>取消</button>
              <button type="button" className="danger" disabled={action.busy}
                onClick={event => save(event.currentTarget.form!, true)}>撤销权限</button>
            </>}
          </div>
        </form>
        {notice && <div role="status">{notice}</div>}
        <ErrorNotice error={action.error} />
      </section>
    </div>
  )
}

type GuideProps = { id: string; manage: boolean; initial: string }

function guidePayload(form: HTMLFormElement, upload: boolean, files: File[]) {
  const data = new FormData(form)
  if (upload) {
    data.delete('file')
    data.append('file', files[0], files[0].name)
  }
  return upload ? data : Object.fromEntries(data)
}

export function Guides({ id, manage, initial }: GuideProps) {
  const list = useList<GuideRef>(id, '/guides')
  const [choice, choose] = useState(initial)
  const [publishing, publish] = useState(false)
  const [upload, setUpload] = useState(false)
  const [files, setFiles] = useState<File[]>([])
  const [fileError, setFileError] = useState('')
  const picker = useRef<FilePickerHandle>(null)
  const selected = choice || list.items[0]?.guide_version_id
  const action = useAction()

  const visible = publishing ? '' : selected

  function open(value: string) {
    publish(false)
    choose(value)
    action.clear()
  }

  function create(form: HTMLFormElement) {
    if (upload && !files.length) {
      setFileError('请选择文件')
      picker.current?.focus()
      return
    }
    if (!form.reportValidity()) return
    const data = guidePayload(form, upload, files)
    void action.run(async () => {
      const path = upload ? '/guides/from-file' : '/guides'
      const guide = await api<Guide>(id, path, { method: 'POST', data })
      list.refresh()
      open(guide.guide_version_id)
    })
  }

  return (
    <div className="columns">
      <section>
        <div className="line"><h2>已发布版本</h2>
          <button className="quiet" onClick={list.refresh}>刷新</button>
        </div>
        <ListNotice list={list} empty="暂无已发布版本。" hint="点击「发布新版本」创建第一份指南。" />
        {list.items.map(item => <button className="choice" key={item.guide_version_id}
          aria-pressed={visible === item.guide_version_id}
          onClick={() => open(item.guide_version_id)}>{item.version}</button>)}
        {manage && <button className="quiet" onClick={() => publish(true)}>发布新版本</button>}
      </section>
      {publishing ? <section>
        <h2>发布新版本</h2>
        <form noValidate onSubmit={event => { event.preventDefault(); create(event.currentTarget) }}>
          <label>版本号<input required name="version" maxLength={80} /></label>
          <label className="check"><input type="checkbox" checked={upload} onChange={e => setUpload(e.target.checked)} />从原件发布指南</label>
          <GuideSource upload={upload} files={files} setFiles={next => { setFiles(next); setFileError('') }}
            fileError={fileError} clearFileError={() => setFileError('')} picker={picker}/>
          <p className="field-note">发布后只读，旧任务继续使用原版。</p>
          <button disabled={action.busy}>确认发布</button>
        </form>
        <ErrorNotice error={action.error} />
      </section> : <Reader key={selected} id={id} version={selected} />}
    </div>
  )
}

function GuideSource({ upload, files, setFiles, fileError, clearFileError, picker }: {
  upload: boolean; files: File[]; setFiles: (files: File[]) => void; fileError: string;
  clearFileError: () => void; picker: React.RefObject<FilePickerHandle | null>
}) {
  if (!upload) return <label>指南正文<textarea name="content" required rows={12} maxLength={100000} /></label>
  return <>
    <span className="field-label">指南原件</span>
    <FilePicker ref={picker} name="file" label="指南原件" policy={guidePolicy} value={files}
      onChange={setFiles} error={fileError} onClearError={clearFileError}/>
    <p className="field-note">将从原件提取正文，原件随研究包保存。</p>
  </>
}

function Reader({ id, version }: { id: string; version: string }) {
  const [guide, setGuide] = useState<Guide>()
  const [status, setStatus] = useState('加载中…')
  const [revision, reload] = useState(0)
  const action = useAction()
  const path = '/guides/' + version
  useEffect(() => {
    if (!version) return
    let active = true
    api<Guide>(id, path).then(value => {
      if (active) setGuide(value)
    }).catch(error => { if (active) setStatus(message(error)) })
    return () => { active = false }
  }, [id, path, revision])

  function acknowledge() {
    void action.run(async () => {
      await api(id, path + '/ack', { method: 'PUT' })
      setGuide(await api<Guide>(id, path))
    })
  }

  if (!version) return null
  if (!guide) return <section>{status}<button onClick={() => reload(revision + 1)}>重新加载</button></section>
  return <section>
    <h2>标注指南 · {guide.version}</h2>
    <div className="reading">{guide.rules.content ?? JSON.stringify(guide.rules, null, 2)}</div>
    <details className="meta-details"><summary>核对信息</summary><small>规则摘要 · {guide.rules_sha256}</small></details>
    {guide.acknowledged_at
      ? <div className="success">已确认阅读 · {new Date(guide.acknowledged_at).toLocaleString('zh-CN')}</div>
      : <button disabled={action.busy} onClick={acknowledge}>确认已阅读</button>}
    <ErrorNotice error={action.error} />
  </section>
}
