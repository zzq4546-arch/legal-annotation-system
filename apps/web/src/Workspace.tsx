import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './Studio'
import type { User } from './session'
import type { Project } from './projectApi'
import { Health } from './Health'
import { Members, Guides } from './People'
import { BatchImports } from './BatchImports'
import { Library } from './Documents'
import { Tasks, Rounds } from './Tasks'
import { Reimports } from './Reimports'
import { Quality } from './Quality'
import { Results } from './Results'
import { Teaching } from './Teaching'
import { Classes } from './Classes'
import { PublishExamples } from './PublishExamples'
import { usePreferences } from './PreferencesProvider'
import { Navigation, useNarrow } from './Navigation'
import type { SettingsTab } from './SettingsDialog'
import { WorkspaceSwitcher } from '../admin/WorkspaceSwitcher'
import { ProjectStatusBanner } from '../admin/ProjectStatusBanner'
import { NotificationBell } from '../admin/NotificationBell'
import { InvitesPanel } from '../admin/InvitesPanel'
import { ProjectLifecycle } from '../admin/ProjectLifecycle'

type Props = {
  user: User
  project: Project
  notice: string
  onBack: () => void
  onLogout: () => void
  onSettings: (tab?: SettingsTab) => void
  onReload: () => Promise<User | null>
  onOpenAdmin?: () => void
  onOpenProject?: (projectId: string) => void
  onCreateProject?: () => void
}

function availableTabs(project: Project) {
  const roles = project.capabilities
  const manage = roles.includes('MANAGE_WORK')
  const visible = {
    我的任务: roles.includes('ANNOTATE'),
    文书导入: manage,
    批量导入: manage,
    归档导入: manage,
    任务轮次: manage || roles.includes('LEAD_REVIEW'),
    质量看板: manage || roles.includes('LEAD_REVIEW'),
    定稿下载: roles.includes('EXPORT'),
    班级管理: roles.includes('TEACH'),
    学情分析: roles.includes('TEACH'),
    发布样例: roles.includes('TEACH') && roles.includes('PUBLISH_EXAMPLES'),
    标注指南: true,
    成员权限: manage,
  }
  return Object.entries(visible).filter(([,show]) => show).map(([name]) => name)
}

function isSwitcherShortcut(event: KeyboardEvent) {
  return (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'
}

function Switcher({tabs,go}:{tabs:string[];go:(name:string)=>void}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [kw,search] = useState('')
  const [cursor,point] = useState(0)
  const results = tabs.filter(t=>t.includes(kw.trim()))
  const index = Math.min(cursor,results.length-1)
  const arrows:Record<string,number> = {ArrowUp:-1,ArrowDown:1}
  function open() {
    search(''); point(0)
    dialog.current?.showModal()
    dialog.current?.querySelector('input')?.focus()
  }
  function choose(name:string) {
    dialog.current?.close()
    go(name)
  }
  function move(step:number) {
    const next=(index+step+results.length)%results.length
    point(next)
    dialog.current?.querySelectorAll('button[data-result]')[next]?.scrollIntoView({block:'nearest'})
  }
  useEffect(()=>{
    function shortcut(e:KeyboardEvent) {
      if (document.querySelector('[aria-modal="true"]:not([inert] *)')) return
      if (!isSwitcherShortcut(e)) return
      e.preventDefault()
      if (dialog.current?.open) dialog.current.close()
      else open()
    }
    window.addEventListener('keydown',shortcut)
    return ()=>window.removeEventListener('keydown',shortcut)
  },[])
  return <>
    <button type="button" className="jump" onClick={open} aria-label="快速切换"><Icon name="搜索" size={16}/><span>快速切换</span><kbd>Ctrl K</kbd></button>
    <dialog className="switcher" ref={dialog} aria-label="切换项目功能" onClick={e=>{
      if(e.target===e.currentTarget) dialog.current?.close()
    }}>
      <div>
        <div className="actions"><Icon name="搜索"/>
          <input type="search" aria-label="搜索功能" placeholder="输入要去的页面" value={kw}
            onChange={e=>{search(e.target.value);point(0)}} onKeyDown={e=>{
              if (e.nativeEvent.isComposing || !results.length) return
              if (e.key==='Enter') { e.preventDefault(); choose(results[index]) }
              if (arrows[e.key]) { e.preventDefault(); move(arrows[e.key]) }
            }}/>
          <button type="button" className="quiet" aria-label="关闭" onClick={()=>dialog.current?.close()}><Icon name="关闭"/></button>
        </div>
        {results.map((name,i)=><button type="button" key={name} data-result={i===index} onClick={()=>choose(name)}><Icon name={name}/>{name}</button>)}
        {!results.length && <small>没有匹配的功能。</small>}
      </div>
    </dialog>
  </>
}

function TextSizeButton() {
  const { preferences, update } = usePreferences()
  const large = preferences.readingSize > 18
  return <button type="button" className="quiet icon-button size" aria-label={large ? '恢复正文字号' : '放大正文'}
    aria-pressed={large} title={large ? '恢复正文字号' : '放大正文'}
    onClick={() => update({ readingSize: large ? 18 : 22 })}><Icon name="文字" size={18}/></button>
}

function currentTab(tabs: string[], selected: string) {
  return tabs.includes(selected) ? selected : tabs[0]
}

// 通知或分享链接可以携带 ?tab=定稿下载 等目标页；只接受当前角色可见的标签。
function tabFromHash(tabs: string[]) {
  const query = location.hash.includes('?') ? location.hash.slice(location.hash.indexOf('?') + 1) : ''
  const name = new URLSearchParams(query).get('tab') || ''
  return tabs.includes(name) ? name : ''
}

function needsSidebarBar(layout: string, narrow: boolean) {
  return layout === 'sidebar' && !narrow
}

function collapsedFlag(layout: string, collapsed: boolean) {
  return layout === 'sidebar' && collapsed
}

function WorkspaceActions({ tabs, go, onSettings }: { tabs: string[]; go: (name: string) => void; onSettings: Props['onSettings'] }) {
  return <div className="workspace-actions">
    <NotificationBell/>
    <Switcher tabs={tabs} go={go}/>
    <TextSizeButton/>
    <button type="button" className="quiet icon-button" data-settings-trigger aria-label="设置" title="设置"
      onClick={() => onSettings('general')}><Icon name="设置" size={18}/></button>
  </div>
}

export function Workspace({ user, project, notice, onBack, onLogout, onSettings, onReload, onOpenAdmin, onOpenProject, onCreateProject }: Props) {
  const id = project.project_id
  const manage = project.capabilities.includes('MANAGE_WORK')
  const tabs = availableTabs(project)
  const [selected, select] = useState({ name: tabFromHash(tabs) || tabs[0], resource: '' })
  const tab = currentTab(tabs, selected.name)
  const { preferences } = usePreferences()
  const narrow = useNarrow()
  const sidebarWide = needsSidebarBar(preferences.navigation, narrow)
  const collapsed = preferences.sidebarCollapsed

  const [dirty, setDirty] = useState(false)

  // 手动导航给用户取消的机会。服务端撤权或会话失效仍直接卸载。
  function canLeave() {
    return !dirty || window.confirm('本页还有未保存的修改。离开后只能恢复上次保存的草稿，确定离开吗？')
  }

  useEffect(() => {
    if (!dirty) return
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  // 只有当前标签页会挂载和请求数据。跨页面跳转时携带目标指南或轮次的 ID。
  function navigate(name: string, resource = '') {
    if (name === tab && resource === selected.resource) return
    if (name === tab || canLeave()) {
      select({ name, resource })
      window.scrollTo(0,0)
    }
  }

  function leave(action: () => void) {
    if (canLeave()) action()
  }

  const pages: Record<string, ReactNode> = {
    发布样例: <PublishExamples project={id} />,
    班级管理: <Classes project={id} teach={room=>navigate('学情分析',room)}/>,
    学情分析: <Teaching project={id} initial={selected.resource} manage={()=>navigate('班级管理')} publish={project.capabilities.includes('PUBLISH_EXAMPLES')}/>,
    成员权限: <><Members id={id} /><InvitesPanel key={id} project={id} capabilities={project.capabilities} /><ProjectLifecycle project={project} onReload={onReload} onGone={onBack} /></>,
    归档导入: <Reimports project={id} />,
    定稿下载: <Results project={id} />,
    标注指南: <Guides id={id} manage={manage} initial={selected.resource} />,
    批量导入: <BatchImports project={id} setDirty={setDirty} canLeave={canLeave}
      openWork={value => navigate('任务轮次', value)} />,
    文书导入: <Library id={id} created={value => navigate('任务轮次', value)} />,
    质量看板: <Quality project={id} open={(work,review='') => navigate('任务轮次',work+'/'+review)} />,
    任务轮次: <Rounds user={user.user_id} id={id} manage={manage} initial={selected.resource}
      setDirty={setDirty} canLeave={canLeave} />,
    我的任务: <Tasks id={id} setDirty={setDirty} canLeave={canLeave} read={value => navigate('标注指南', value)} />,
  }

  const actions = <WorkspaceActions tabs={tabs} go={navigate} onSettings={onSettings}/>
  const switcher = <WorkspaceSwitcher user={user} currentProjectId={id} onHome={() => leave(onBack)}
    onAdmin={onOpenAdmin} onProject={pid => { if (pid === id) return; if (onOpenProject) leave(() => onOpenProject(pid)); else leave(onBack) }}
    onCreateProject={onCreateProject}/>

  return <main className="workspace desk app-shell" data-layout={preferences.navigation}
    data-collapsed={collapsedFlag(preferences.navigation, collapsed)}>
    <Navigation login={user.login} projectName={project.name} tabs={tabs} current={tab} actions={actions}
      onNavigate={name => navigate(name)} onBack={() => leave(onBack)} onLogout={() => leave(onLogout)} onSettings={onSettings} switcher={switcher}/>
    <div className="workarea" key="workarea">
      {sidebarWide && <header className="bar">
        <h1>{project.name}</h1>
        <div className="bar-actions">{actions}</div>
      </header>}
      {notice && <div role="alert">{notice}</div>}
      <ProjectStatusBanner status={project.status}/>
      <div className="page" key={tab}>{pages[tab]}</div>
      <Health/>
    </div>
  </main>
}
