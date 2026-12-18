import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { retryDelay, type Recovery } from './draftSync'
import type { DraftContent } from './projectApi'

type Activity = 'loading' | 'saving' | 'checking' | 'comparing' | 'idle'
type Request = (signal: AbortSignal) => Promise<void>

// 点击、计时器和联网事件可能同时触发。用同一把锁覆盖取令牌、发请求、读取结果的全过程。
export function useDraftRequest(blocked: boolean, fail: (cause: unknown) => void) {
  const [activity, setActivity] = useState<Activity>('loading')
  const active = useRef<AbortController>(null)

  useLayoutEffect(() => () => {
    active.current?.abort()
    active.current = null
  }, [])

  async function run(kind: Activity, request: Request) {
    if (blocked || active.current) return
    const controller = new AbortController()
    active.current = controller
    setActivity(kind)
    try {
      await request(controller.signal)
    } catch (cause) {
      if (!controller.signal.aborted) fail(cause)
    } finally {
      finish(controller)
    }
  }

  function finish(controller: AbortController) {
    if (controller !== active.current) return
    active.current = null
    setActivity('idle')
  }

  return { activity, run }
}

// 有的故障只会让请求超时，浏览器仍报告在线。两种情况都先读回核对，不能直接补写。
export function useRecovery() {
  const [offline, setOffline] = useState(!navigator.onLine)
  const [pending, setPending] = useState<Recovery>()
  const failures = useRef(0)

  useEffect(() => {
    function disconnect() {
      setOffline(true)
      setPending(current => current ?? { retryAt: 0 })
    }
    function reconnect() {
      setOffline(false)
      setPending(current => ({ ...current, retryAt: 0 }))
    }
    window.addEventListener('offline', disconnect)
    window.addEventListener('online', reconnect)
    return () => {
      window.removeEventListener('offline', disconnect)
      window.removeEventListener('online', reconnect)
    }
  }, [])

  function retry(sent?: DraftContent) {
    const delay = retryDelay(++failures.current)
    setPending({ sent, retryAt: Date.now() + delay })
  }

  // 只有确认落库或放弃本次编辑才清零。GET 成功但写入持续失败时仍要退避。
  function reset() {
    failures.current = 0
    setPending(undefined)
  }

  return { offline, pending, retry, reset, resume: () => setPending(undefined) }
}

export function useSaveTimer(enabled: boolean, at: number | undefined, save: () => void) {
  const tick = useEffectEvent(save)
  useLayoutEffect(() => {
    if (!enabled || at === undefined) return
    const timer = window.setTimeout(() => tick(), Math.max(0, at - Date.now()))
    return () => window.clearTimeout(timer)
  }, [at, enabled])
}

export function useSaveShortcut(enabled: boolean, canSave: boolean, save: () => void) {
  const run = useEffectEvent(save)
  useEffect(() => {
    if (!enabled) return
    function key(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return
      event.preventDefault()
      if (canSave) run()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [enabled, canSave])
}
