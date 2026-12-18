import { useLayoutEffect, useRef, useState } from 'react'

// 关闭立即撤销交互，仅保留浮层到自身的 CSS 过渡结束。反向打开会取消旧的卸载回调。
export function useLayer(open: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const [retained, retain] = useState(false)
  useLayoutEffect(() => {
    if (open) return retain(true)
    const transitions = ref.current?.getAnimations() ?? []
    if (!transitions.length) return retain(false)
    let current = true
    void Promise.allSettled(transitions.map(item => item.finished)).then(() => {
      if (current) retain(false)
    })
    return () => { current = false }
  }, [open])
  return { mounted: open || retained, ref }
}
