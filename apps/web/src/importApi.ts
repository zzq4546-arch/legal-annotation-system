import { useEffect, useState } from 'react'
import { api, ApiError, message } from './projectApi'

export const labels = {
  QUEUED: '排队中', RUNNING: '解析中', READY: '待校正', FAILED: '解析失败',
  CANCELLED: '已取消', CONFIRMED: '已确认', ASSIGNED: '已分派',
}
export type Item = {
  item_id: string; position: number; filename: string; state: keyof typeof labels
  attempts: number; revision: number; failure: string | null
  document_version_id: string | null; title: string | null; case_type: string | null; work_item_id: string | null
}
export type Result = { batch_id: string; work_item_ids: string[] }
export type Batch = { batch_id: string; name: string; created_at: string }
export type Context = { project: string; path: string; refresh: () => void }
export const active = (row: Item) => row.state === 'QUEUED' || row.state === 'RUNNING'

function denied(error: unknown) {
  return error instanceof ApiError && [401,403,404].includes(error.status)
}

// 上一轮返回后再安排下一轮。切换批次和写入成功时取消旧请求，避免旧进度覆盖确认结果。
export function useProgress(project: string, path: string) {
  const [items, setItems] = useState<Item[]>([])
  const [error, fail] = useState('')
  const [revision, refresh] = useState(0)
  useEffect(() => {
    const control = new AbortController()
    let timer: number | undefined
    function onFailure(cause: unknown) {
      if (control.signal.aborted) return
      fail(message(cause))
      if (denied(cause)) setItems([])
      else timer = window.setTimeout(read, 4000)
    }
    async function read() {
      try {
        const rows = await api<Item[]>(project, path, { signal: control.signal })
        if (control.signal.aborted) return
        setItems(rows)
        fail('')
        if (rows.some(active)) timer = window.setTimeout(read, 2000)
      } catch (cause) {
        onFailure(cause)
      }
    }
    void read()
    return () => { control.abort(); clearTimeout(timer) }
  }, [project, path, revision])
  return { items, error, refresh: () => refresh(n => n + 1) }
}
