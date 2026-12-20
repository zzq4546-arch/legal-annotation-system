import { useEffect, useState } from 'react'
import * as api from './session'

// 等待服务端 30 分钟空闲期结束后再查，定期轮询会让会话一直续期。
const idleCheckDelay = 30 * 60 * 1000 + 1000

async function readSession(previous: api.User | null) {
  try {
    const user = await api.currentUser()
    const notice = previous && !user ? '登录已失效，请重新登录。' : ''
    return { user, notice }
  } catch {
    // 网络故障不能证明会话已失效，保留上次确认的身份。
    return { user: previous, notice: '暂时无法核实登录状态，请检查连接。' }
  }
}

export function useSession() {
  const [user, setUser] = useState<api.User | null>(null)
  const [phase, setPhase] = useState<'initializing' | 'ready' | 'submitting'>('initializing')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    function expire() {
      setUser(null)
      setNotice('登录已失效，请重新登录。')
    }
    window.addEventListener('session-expired', expire)
    return () => window.removeEventListener('session-expired', expire)
  }, [])

  useEffect(() => {
    if (phase === 'submitting') return

    // 连续切换窗口时，只有最后一次查询可以更新页面。
    let latest = 0
    async function refresh() {
      const id = ++latest
      const next = await readSession(user)
      if (id !== latest) return
      setUser(next.user)
      setNotice(next.notice)
      setPhase('ready')
    }

    if (phase === 'initializing') void refresh()
    let timer: number | undefined
    if (user) {
      timer = window.setTimeout(refresh, idleCheckDelay)
      window.addEventListener('focus', refresh)
      window.addEventListener('online', refresh)
    }
    return () => {
      latest++
      clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [user, phase])

  async function submit(action: () => Promise<api.User | null>) {
    setPhase('submitting')
    setNotice('')
    try {
      setUser(await action())
    } catch (error) {
      setNotice(error instanceof api.SessionError
        ? error.message
        : '操作结果未确认，请检查连接后刷新页面。')
    } finally {
      setPhase('ready')
    }
  }

  // 管理操作创建项目后在不整页刷新的情况下重新读取 /me，让新项目立即进入当前会话。
  async function reload(): Promise<api.User | null> {
    setPhase('submitting')
    setNotice('')
    try {
      const next = await api.currentUser()
      setUser(next)
      return next
    } catch {
      setNotice('暂时无法核实登录状态，请检查连接。')
      return null
    } finally {
      setPhase('ready')
    }
  }

  return {
    user,
    busy: phase !== 'ready',
    initializing: phase === 'initializing',
    notice,
    login: (credentials: api.Credentials) => submit(() => api.login(credentials)),
    logout: () => submit(api.logout),
    reload,
  }
}
