import { useEffect, useRef, useState } from 'react'
import { retryDelay } from './draftSync'
import { api, ApiError, message, type Assignment, type Task } from './projectApi'

async function fetchAssignment(project: string, path: string, claim: boolean, previous?: Assignment) {
  try {
    const opened = await api<Assignment>(project, path, claim ? { method: 'POST' } : {})
    return { opened, error: '' }
  } catch (cause) {
    // 权限被撤销或轮次暂停时清除正文。暂时断网只隐藏，复查成功后恢复本页操作。
    const denied = cause instanceof ApiError && [401, 403, 404, 409].includes(cause.status)
    return { opened: denied ? undefined : previous, error: message(cause) }
  }
}

// 领取、继续和重新核验共用同一个详情入口。列表刷新独立进行。
export function useAssignment(project: string, refreshList: () => void) {
  const [opened, setOpened] = useState<Assignment>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const latest = useRef(0)
  const failures = useRef(0)

  function close(reason = '') {
    latest.current++
    setOpened(undefined)
    setBusy(false)
    setError(reason)
    refreshList()
  }

  async function load(path: string, claim: boolean, previous?: Assignment) {
    const request = ++latest.current
    setBusy(true)
    setError('')
    const result = await fetchAssignment(project, path, claim, previous)
    if (request !== latest.current) return
    failures.current = result.error ? failures.current + 1 : 0
    setOpened(result.opened)
    setError(result.error)
    setBusy(false)
    refreshList()
  }

  function enter(task?: Task) {
    setOpened(undefined)
    if (!task) return load('/assignments/next', true)
    const path = '/assignments/' + task.assignment_id
    const resume = task.my_progress.state !== 'READY'
    return resume ? load(path, false) : load(path + '/claim', true)
  }

  function recheck() {
    if (opened) void load('/assignments/' + opened.assignment_id, false, opened)
  }

  useEffect(() => {
    if (!opened) return
    window.addEventListener('focus', recheck)
    return () => window.removeEventListener('focus', recheck)
  }, [project, opened])

  // 切回窗口恰好断线时，先恢复任务授权，工作台才能继续核对草稿。绝不自动重放领取。
  useEffect(() => {
    if (!opened || !error) return
    window.addEventListener('online', recheck)
    const timer = window.setTimeout(recheck, retryDelay(failures.current))
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', recheck)
    }
  }, [project, opened, error])

  const blocked = !!opened && (busy || !!error)
  return { opened, busy, error, blocked, enter, recheck, close }
}
