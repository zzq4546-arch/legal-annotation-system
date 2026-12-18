import { useEffect, useRef, useState } from 'react'
import type { User } from '../src/session'
import { Icon } from '../src/Studio'

type Props = {
  user: User
  currentProjectId?: string
  onHome: () => void
  onAdmin?: () => void
  onProject: (projectId: string) => void
  onCreateProject?: () => void
}

export function WorkspaceSwitcher({ user, currentProjectId, onHome, onAdmin, onProject, onCreateProject }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const staff = user.system_role === 'ADMIN' || user.system_role === 'SUPER_ADMIN'
  const projects = user.projects.filter(p => p.name.toLowerCase().includes(query.trim().toLowerCase()))
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); root.current?.querySelector('button')?.focus() } }
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key) }
  }, [open])
  const currentName = currentProjectId ? user.projects.find(p => p.project_id === currentProjectId)?.name : '个人工作空间'
  return <div className="space-switcher" ref={root}>
    <button type="button" className="space-trigger" aria-label="切换工作空间" aria-haspopup="menu" aria-expanded={open} title={currentName || '个人工作空间'} onClick={() => setOpen(v => !v)}>
      <span className="space-mark"><Icon name="项目" size={16}/></span>
      <span className="space-name">{currentName || (staff ? '系统管理中心' : '个人工作空间')}</span>
      <Icon name="更多" size={16}/>
    </button>
    {open && <div className="space-menu" role="menu">
      <label className="space-search"><Icon name="搜索" size={15}/><input aria-label="搜索工作空间" placeholder="搜索项目或空间" value={query} onChange={e => setQuery(e.target.value)} autoFocus/></label>
      <button type="button" role="menuitem" className={!currentProjectId ? 'active' : ''} onClick={() => { setOpen(false); onHome() }}><Icon name="用户" size={16}/>个人工作空间</button>
      {staff && <button type="button" role="menuitem" onClick={() => { setOpen(false); onAdmin?.() }}><Icon name="设置" size={16}/>系统管理中心</button>}
      <hr/>
      {projects.map(p => <button key={p.project_id} type="button" role="menuitem" title={p.name} className={p.project_id === currentProjectId ? 'active' : ''} onClick={() => { setOpen(false); onProject(p.project_id) }}>
        <Icon name="项目" size={16}/><span className="truncate">{p.name}</span>{p.status && p.status !== 'IN_PROGRESS' && <small>{statusLabel(p.status)}</small>}
      </button>)}
      {!projects.length && <small className="space-empty">没有匹配的项目。</small>}
      <hr/>
      <button type="button" role="menuitem" onClick={() => { setOpen(false); onHome() }}><Icon name="项目" size={16}/>查看全部项目</button>
      {user.can_create_projects && <button type="button" role="menuitem" onClick={() => { setOpen(false); onCreateProject?.() }}><Icon name="进入" size={16}/>创建研究项目</button>}
    </div>}
  </div>
}

export function statusLabel(status: string) {
  return ({ DRAFT:'筹备中', IN_PROGRESS:'进行中', PAUSED:'已暂停', COMPLETED:'已完成', ARCHIVED:'已归档', DELETED:'已删除' } as Record<string,string>)[status] || status
}
