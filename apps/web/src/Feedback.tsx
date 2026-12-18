export function ErrorNotice({ error }: { error: string }) {
  return error ? <div role="alert">{error}</div> : null
}

type ListState = { status: string; items: unknown[] }

export function EmptyArt() {
  return <svg className="empty-art" viewBox="0 0 66 54" fill="none" aria-hidden="true">
    <rect x="10.5" y="6.5" width="39" height="42" rx="11" stroke="currentColor" strokeWidth="1.6" opacity=".5"/>
    <path d="M23 36c3-7 5-12 8-17m0 0c3 5 5 10 8 17" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>
    <path d="M25 42h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" opacity=".6"/>
    <circle cx="31" cy="17.5" r="3.2" fill="currentColor" opacity=".85"/>
    <circle cx="22.5" cy="37" r="2.8" stroke="currentColor" strokeWidth="1.6"/>
    <circle cx="39.5" cy="37" r="2.8" stroke="currentColor" strokeWidth="1.6"/>
  </svg>
}

export function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return <div className="empty">
    <EmptyArt/>
    <strong className="empty-title">{title}</strong>
    {hint && <span className="empty-hint">{hint}</span>}
  </div>
}

export function ListNotice({ list, empty, hint }: { list: ListState; empty: string; hint?: string }) {
  if (list.status) return <div aria-live="polite">{list.status}</div>
  return list.items.length ? null : <EmptyState title={empty} hint={hint}/>
}

type Creation = { busy: boolean; pending: boolean; error: string; send: () => Promise<void> }

export function CreationStatus({ action, label }: { action: Creation; label: string }) {
  if (!action.pending) return <ErrorNotice error={action.error} />
  if (action.busy) return <small role="status">正在提交，请稍候…</small>
  return <>
    <div role="alert">请求已发出，正在等待确认结果。请保留当前页面，连接恢复后重试。</div>
    <button onClick={() => action.send()}>用原请求确认{label}结果</button>
  </>
}
