import { LoginPublicMeta } from './PublicPages'
import type { User } from '../src/session'
import { NotificationBell } from './NotificationBell'
import { Icon } from '../src/Studio'
import type { SettingsTab } from '../src/SettingsDialog'

export function HomeActions({ user, busy, onOpenAdmin, onCreateProject, onLogout, onSettings }: { user: User; busy: boolean; onOpenAdmin: () => void; onCreateProject: () => void; onLogout: () => void; onSettings: (tab?: SettingsTab) => void }) {
  const staff = user.system_role === 'ADMIN' || user.system_role === 'SUPER_ADMIN'
  const role = user.system_role === 'SUPER_ADMIN' ? '超级管理员' : user.system_role === 'ADMIN' ? '系统管理员' : '普通用户'
  return <div className="actions home-actions">
    <div className="home-user"><span className="avatar" aria-hidden="true">{user.login.slice(0,1).toUpperCase()}</span><div><h1>{user.display_name || user.login}</h1><small>{role} · {user.login}</small></div></div>
    <NotificationBell/>
    <LoginPublicMeta signedIn/>
    {staff && <button className="quiet" onClick={onOpenAdmin}><Icon name="设置" size={17}/>系统管理中心</button>}
    {user.can_create_projects && <button className="quiet" onClick={onCreateProject}><Icon name="项目" size={17}/>创建研究项目</button>}
    <button className="quiet icon-button" data-settings-trigger aria-label="设置" title="设置" onClick={() => onSettings('general')}><Icon name="设置" size={18}/></button>
    <button className="quiet" disabled={busy} onClick={onLogout}><Icon name="退出" size={17}/>退出登录</button>
  </div>
}
