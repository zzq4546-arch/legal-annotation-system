import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLayer } from './useLayer'
import { Icon, Brand } from './Studio'
import { usePreferences } from './PreferencesProvider'
import type { SettingsTab } from './SettingsDialog'
import './navigation.css'

type NavProps = {
  login: string
  projectName: string
  tabs: string[]
  current: string
  actions: ReactNode
  onNavigate: (name: string) => void
  onBack: () => void
  onLogout: () => void
  onSettings: (tab?: SettingsTab) => void
  switcher?: ReactNode
}

type MenuItem = { label: string; icon: string; onSelect: () => void; danger?: boolean; separated?: boolean }
type MenuProps = {
  trigger: ReactNode
  label: string
  items: MenuItem[]
  className?: string
  triggerClassName?: string
  active?: boolean
}

function tabTitle(name: string) {
  const labels: Record<string, string> = { 学情分析: '学情分析与短练', 发布样例: '发布样例练习' }
  return labels[name] ?? name
}

const NAV_GROUPS = [
  ['教学', '班级管理', '学情分析', '发布样例'],
  ['标注与审查', '我的任务', '任务轮次'],
  ['文书库', '文书导入', '批量导入'],
  ['质量与成果', '质量看板', '定稿下载', '归档导入'],
  ['项目设置', '标注指南', '成员权限'],
]

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const change = () => setMatches(media.matches)
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [query])
  return matches
}

export function useNarrow() {
  return useMediaQuery('(max-width: 960px)')
}

function useWindowWidth() {
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const change = () => setWidth(window.innerWidth)
    window.addEventListener('resize', change)
    return () => window.removeEventListener('resize', change)
  }, [])
  return width
}

function menuStep(key: string) {
  if (key === 'ArrowDown') return 1
  if (key === 'ArrowUp') return -1
  return 0
}

function moveMenuFocus(event: React.KeyboardEvent<HTMLDivElement>, panel: HTMLElement | null) {
  const step = menuStep(event.key)
  if (!step || !panel) return
  event.preventDefault()
  const buttons = Array.from(panel.querySelectorAll<HTMLElement>('[role="menuitem"]'))
  if (!buttons.length) return
  const current = buttons.indexOf(document.activeElement as HTMLElement)
  buttons[(current + step + buttons.length) % buttons.length]?.focus()
}

function MenuPanel({ root, panel, open, items, close, select }: {
  open: boolean
  root: React.RefObject<HTMLDivElement | null>
  panel: React.RefObject<HTMLDivElement | null>
  items: MenuItem[]
  close: (restore?: boolean) => void
  select: (item: MenuItem) => void
}) {
  useEffect(() => {
    if (open) panel.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [panel, open])
  useEffect(() => {
    if (!open) return
    function pointer(event: PointerEvent) {
      if (root.current && !root.current.contains(event.target as Node)) close()
    }
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close(true)
      }
    }
    document.addEventListener('pointerdown', pointer)
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('pointerdown', pointer)
      document.removeEventListener('keydown', key)
    }
  }, [root, close, open])
  return <div className="menu-panel" inert={!open} aria-hidden={!open} role="menu" ref={panel} onKeyDown={event => moveMenuFocus(event, panel.current)}>
    {items.map(item => <div className="menu-entry" key={item.label}>
      {item.separated && <hr/>}
      <button type="button" role="menuitem" className={item.danger ? 'menu-item danger-item' : 'menu-item'}
        onClick={() => select(item)}><Icon name={item.icon} size={17}/><span>{item.label}</span></button>
    </div>)}
  </div>
}

function Menu({ trigger, label, items, className = '', triggerClassName = '', active = false }: MenuProps) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const menu = useLayer(open)
  const triggerRef = useRef<HTMLButtonElement>(null)

  function close(restore = false) {
    setOpen(false)
    if (restore) triggerRef.current?.focus()
  }

  function select(item: MenuItem) {
    setOpen(false)
    item.onSelect()
  }

  function key(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close(true)
  }

  return <div className={'menu ' + className} ref={root} onKeyDown={key}>
    <button ref={triggerRef} type="button" className={triggerClassName} aria-label={label}
      aria-haspopup="menu" aria-expanded={open} data-active={active}
      onClick={() => setOpen(value => !value)}>{trigger}</button>
    {menu.mounted && <MenuPanel root={root} panel={menu.ref} open={open} items={items} close={close} select={select}/>}
  </div>
}

function accountItems(onSettings: NavProps['onSettings'], onLogout: () => void): MenuItem[] {
  return [
    { label: '个人设置', icon: '设置', onSelect: () => onSettings('general') },
    { label: '快捷键', icon: '键盘', onSelect: () => onSettings('shortcuts') },
    { label: '退出登录', icon: '退出', danger: true, separated: true, onSelect: onLogout },
  ]
}

function accountTrigger(login: string) {
  return <>
    <span className="avatar" aria-hidden="true">{login.slice(0, 1).toUpperCase()}</span>
    <span className="account-name">{login}</span>
    <Icon name="更多" size={17}/>
  </>
}

type PanelProps = Pick<NavProps, 'login' | 'tabs' | 'current' | 'onNavigate' | 'onBack' | 'onLogout' | 'onSettings' | 'switcher'>
  & { collapsed: boolean; onClose?: () => void }

function FoldButton({ collapsed }: { collapsed: boolean }) {
  const { update } = usePreferences()
  const label = collapsed ? '展开侧栏' : '收起侧栏'
  return <button type="button" className="quiet icon-button fold" aria-label={label} title={label}
    onClick={() => update({ sidebarCollapsed: !collapsed })}><Icon name={collapsed ? '展开' : '折叠'} size={18}/></button>
}

function SidebarPanel(props: PanelProps) {
  const { login, tabs, current, collapsed, onNavigate, onBack, onLogout, onSettings, onClose } = props
  const items = accountItems(onSettings, onLogout)
  return <aside className="rail" data-collapsed={collapsed} aria-label="项目侧边导航">
    <div className="rail-head">
      {!onClose && <FoldButton collapsed={collapsed}/>}
      <Brand compact={collapsed}/>
      {onClose && <button type="button" className="drawer-close" aria-label="关闭导航" onClick={onClose}><Icon name="关闭" size={18}/></button>}
    </div>
    {props.switcher}
    <nav className="rail-nav" aria-label="项目功能">
      {NAV_GROUPS.map(([group, ...names]) => {
        const allowed = names.filter(name => tabs.includes(name))
        if (!allowed.length) return null
        return <div className="nav-cluster" role="group" aria-label={group} key={group}>
          {!collapsed && <small className="rail-heading">{group}</small>}
          {allowed.map(name => <button key={name} type="button" className="nav-item" title={name}
            aria-label={name} aria-current={current === name ? 'page' : undefined} onClick={() => onNavigate(name)}>
            <Icon name={name} size={18}/><span>{tabTitle(name)}</span>
          </button>)}
        </div>
      })}
    </nav>
    <div className="rail-foot">
      <button type="button" className="rail-action" title="返回项目" aria-label="返回项目" onClick={onBack}>
        <Icon name="返回" size={18}/><span>返回项目</span>
      </button>
      <div className="rail-account">
        <Menu className="account-menu" triggerClassName="account-trigger" label={'账户菜单：' + login}
          trigger={accountTrigger(login)} items={items}/>
        <button type="button" className="rail-action rail-logout" data-tooltip="退出登录" aria-label="退出登录" onClick={onLogout}>
          <Icon name="退出" size={18}/>
        </button>
      </div>
    </div>
  </aside>
}

function visibleCount(count: number, width: number) {
  if (width < 1024) return 0
  const capacity = width < 1200 ? 2 : width < 1440 ? 3 : 5
  return Math.min(count, capacity)
}

function tabMenuItems(names: string[], onNavigate: (name: string) => void): MenuItem[] {
  return names.map(name => ({ label: name, icon: name, onSelect: () => onNavigate(name) }))
}

function MoreTabs({ names, current, onNavigate, label, trigger }: {
  names: string[]; current: string; onNavigate: (name: string) => void; label: string; trigger: ReactNode
}) {
  return <Menu className="topbar-more" triggerClassName="topbar-tab topbar-more-trigger" label={label}
    active={names.includes(current)} trigger={trigger} items={tabMenuItems(names, onNavigate)}/>
}

function TopbarTabs({ tabs, current, onNavigate, width }: { tabs: string[]; current: string; onNavigate: (name: string) => void; width: number }) {
  const count = visibleCount(tabs.length, width)
  const visible = tabs.slice(0, count)
  const hidden = tabs.slice(count)
  if (!visible.length) return <nav className="topbar-nav" aria-label="项目功能">
    <MoreTabs names={hidden} current={current} onNavigate={onNavigate} label="切换功能"
      trigger={<><Icon name="菜单" size={18}/><span>功能</span></>}/>
  </nav>
  return <nav className="topbar-nav" aria-label="项目功能">
    {visible.map(name => <button key={name} type="button" className="topbar-tab"
      aria-current={current === name ? 'page' : undefined} aria-label={name} onClick={() => onNavigate(name)}>{tabTitle(name)}</button>)}
    {hidden.length > 0 && <MoreTabs names={hidden} current={current} onNavigate={onNavigate} label="更多功能"
      trigger={<><span>更多</span><Icon name="更多" size={16}/></>}/>}
  </nav>
}

function Topbar({ login, projectName, tabs, current, actions, onNavigate, onBack, onLogout, onSettings, switcher }: NavProps) {
  const width = useWindowWidth()
  const items = accountItems(onSettings, onLogout)
  return <header className="topbar">
    <div className="topbar-brand">
      <Brand/>
      {switcher}
      <button type="button" className="topbar-project" title="返回项目" onClick={onBack}>
        <Icon name="返回" size={15}/><span>{projectName}</span>
      </button>
    </div>
    <TopbarTabs tabs={tabs} current={current} onNavigate={onNavigate} width={width}/>
    <div className="topbar-actions">
      {actions}
      <Menu className="account-menu topbar-account" triggerClassName="account-trigger" label={'账户菜单：' + login}
        trigger={accountTrigger(login)} items={items}/>
    </div>
  </header>
}

function MobileSidebar(props: NavProps) {
  const [open, setOpen] = useState(false)
  const drawer = useLayer(open)
  const panel = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  function close(restore = false) {
    setOpen(false)
    if (restore) window.requestAnimationFrame(() => trigger.current?.focus())
  }

  function choose(name: string) {
    close()
    props.onNavigate(name)
  }

  function openSettings(tab?: SettingsTab) {
    close()
    props.onSettings(tab)
  }

  function leaveProject() {
    close()
    props.onBack()
  }

  function logout() {
    close()
    props.onLogout()
  }

  useEffect(() => {
    if (!open) return
    panel.current?.querySelector<HTMLElement>('.rail-nav button')?.focus()
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        close(true)
      }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [open])

  function backdrop(event: React.MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) close(true)
  }

  return <>
    <header className="mobile-bar">
      <button ref={trigger} type="button" className="icon-button" aria-label="打开导航" aria-expanded={open} onClick={() => setOpen(true)}>
        <Icon name="菜单" size={20}/>
      </button>
      <div className="mobile-project"><Brand compact/><span>{props.projectName}</span></div>
      <div className="topbar-actions">{props.actions}</div>
    </header>
    {drawer.mounted && <div ref={drawer.ref} inert={!open} aria-hidden={!open} className="drawer-layer" onMouseDown={backdrop}>
      <div className="drawer-panel" ref={panel} role="dialog" aria-modal="true" aria-label="项目导航">
        <SidebarPanel login={props.login} tabs={props.tabs} current={props.current} collapsed={false}
          onNavigate={choose} onBack={leaveProject} onLogout={logout} onSettings={openSettings} switcher={props.switcher}
          onClose={() => close(true)}/>
      </div>
    </div>}
  </>
}

export function Navigation(props: NavProps) {
  const { preferences } = usePreferences()
  const narrow = useNarrow()
  if (preferences.navigation === 'topbar') return <Topbar {...props}/>
  if (narrow) return <MobileSidebar {...props}/>
  return <SidebarPanel login={props.login} tabs={props.tabs} current={props.current} collapsed={preferences.sidebarCollapsed}
    onNavigate={props.onNavigate} onBack={props.onBack} onLogout={props.onLogout} onSettings={props.onSettings} switcher={props.switcher}/>
}
