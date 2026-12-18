import { useEffect, useRef, useState } from 'react'
import { csrfToken, request } from '../src/session'
import { Icon } from '../src/Studio'

type Notice = { id: string; kind: string; title: string; body: string; link: string | null; read_at: string | null; created_at: string }

// M6-09B：通知铃在多个页面/标签页之间同步未读状态。
// 同源标签页通过 BroadcastChannel + localStorage 版本号互相通知；窗口重新获得焦点时也会拉取最新列表。
const SYNC_KEY = 'las.notifications.changed'

function announceChange() {
  try { localStorage.setItem(SYNC_KEY, String(Date.now())) } catch { /* 存储被禁用不影响本页已读操作 */ }
  try { if (typeof BroadcastChannel !== 'undefined') { const channel = new BroadcastChannel('las-notifications'); channel.postMessage('changed'); channel.close() } } catch { /* 旧浏览器忽略 */ }
}

export function NotificationBell() {
  const [open, setOpen] = useState(false), [unread, setUnread] = useState(0), [items, setItems] = useState<Notice[]>([]), [error, setError] = useState('')
  const root = useRef<HTMLDivElement>(null)
  async function load() {
    try {
      const r = await request('/notifications?limit=12')
      if (!r.ok) { setError('通知暂不可用'); return }
      const data = await r.json(); setItems(data.items || []); setUnread(data.unread || 0); setError('')
    } catch { setError('通知暂不可用') }
  }
  useEffect(() => {
    void load()
    const timer = window.setInterval(() => { if (!document.hidden) void load() }, 45000)
    const sync = () => { if (!document.hidden) void load() }
    const storage = (event: StorageEvent) => { if (event.key === SYNC_KEY) void load() }
    let channel: BroadcastChannel | null = null
    try { channel = new BroadcastChannel('las-notifications'); channel.onmessage = sync } catch { /* ignore */ }
    window.addEventListener('focus', sync)
    window.addEventListener('storage', storage)
    return () => {
      window.clearInterval(timer); window.removeEventListener('focus', sync); window.removeEventListener('storage', storage)
      try { channel?.close() } catch { /* ignore */ }
    }
  }, [])
  useEffect(() => {
    if (!open) return
    const out = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', out); document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerdown', out); document.removeEventListener('keydown', key) }
  }, [open])
  async function read(n: Notice, jump: boolean) {
    if (!n.read_at) {
      try {
        const res = await request('/notifications/' + n.id + '/read', { method: 'POST', headers: { 'X-CSRF-Token': await csrfToken() } })
        if (res.ok || res.status === 404) {
          setItems(v => v.map(x => x.id === n.id ? { ...x, read_at: x.read_at || new Date().toISOString() } : x))
          setUnread(v => Math.max(0, v - 1)); announceChange()
        } else setError('标记已读失败，请稍后重试。')
      } catch { setError('标记已读失败，请稍后重试。') }
    }
    if (jump) { setOpen(false); window.location.href = n.link || '/#/' }
  }
  async function readAll() {
    try {
      const res = await request('/notifications/read-all', { method: 'POST', headers: { 'X-CSRF-Token': await csrfToken() } })
      if (res.ok) { announceChange(); await load() } else setError('全部已读失败，请稍后重试。')
    } catch { setError('全部已读失败，请稍后重试。') }
  }
  return <div className="notification-bell" ref={root}>
    <button type="button" className="quiet icon-button bell-button" aria-label={unread ? '通知，' + unread + '条未读' : '通知'} aria-expanded={open} aria-haspopup="dialog" onClick={() => { setOpen(v => !v); if (!open) void load() }}>
      <Icon name="更多" size={18}/>{unread > 0 && <span className="unread-dot">{unread > 9 ? '9+' : unread}</span>}
    </button>
    {open && <div className="notification-panel" role="dialog" aria-label="通知中心">
      <div className="panel-head"><strong>通知</strong><button type="button" className="link-button" onClick={() => void readAll()} disabled={!unread}>全部已读</button></div>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!items.length && <p className="empty-note">暂无通知。</p>}
      <div className="notice-list">{items.map(n => <button type="button" key={n.id} className={n.read_at ? 'notice-item' : 'notice-item unread'} onClick={() => void read(n, true)}>
        <strong>{n.title}</strong><span>{n.body}</span><small>{new Date(n.created_at).toLocaleString('zh-CN')}{n.read_at ? '' : ' · 未读'}</small>
      </button>)}</div>
    </div>}
  </div>
}
