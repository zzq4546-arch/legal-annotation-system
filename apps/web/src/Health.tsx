import { useEffect, useRef, useState } from 'react'

const messages = {
  down: '连接失败，服务暂不可用。如有未保存的内容，请保留本页，恢复后重试。',
  offline: '浏览器已离线，联网后将重新检查',
}

async function serviceReady() {
  try {
    const response = await fetch('/actuator/health/readiness', {
      cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(6000),
    })
    return response.ok && (await response.json()).status === 'UP'
  } catch {
    return false
  }
}

export function Health() {
  const [status, setStatus] = useState<keyof typeof messages | null>(null)
  const latest = useRef(0)

  async function check() {
    const request = ++latest.current
    const ready = await serviceReady()
    if (request !== latest.current) return
    setStatus(ready ? null : 'down')
  }

  useEffect(() => {
    // 断网前的健康检查即使稍后才成功，也不能覆盖当前离线状态。
    function disconnect() {
      latest.current++
      setStatus('offline')
    }
    if (navigator.onLine) void check()
    else disconnect()
    window.addEventListener('offline', disconnect)
    const reconnect = () => void check()
    window.addEventListener('online', reconnect)
    // 后台轮询不带 Cookie，不延长登录会话，不打断正在编辑的草稿。
    const timer = window.setInterval(() => {
      if (!document.hidden && navigator.onLine) void check()
    }, 30000)
    return () => {
      window.clearInterval(timer)
      latest.current++
      window.removeEventListener('offline', disconnect)
      window.removeEventListener('online', reconnect)
    }
  }, [])

  if (!status) return null
  return <div className="health" role="alert">
    {messages[status]}
    {status === 'down' && <button className="quiet" onClick={() => void check()}>重新检查</button>}
  </div>
}
