import { fullMotion } from './preferences'

const LOCATED = 'data-located'
const timers = new WeakMap<HTMLElement, number>()

function scrollContainer(element: HTMLElement) {
  let current = element.parentElement
  while (current && current !== document.body) {
    const style = getComputedStyle(current)
    if (/(auto|scroll)/.test(style.overflowY) && current.scrollHeight > current.clientHeight + 4) return current
    current = current.parentElement
  }
  return null
}

function stickyBottom(bar: HTMLElement) {
  const style = getComputedStyle(bar)
  if (style.position === 'sticky' || style.position === 'fixed') return Math.max(0, bar.getBoundingClientRect().bottom)
  return 0
}

function stickyInset() {
  let inset = 0
  for (const bar of document.querySelectorAll<HTMLElement>('.topbar, .mobile-bar, .bar')) {
    inset = Math.max(inset, stickyBottom(bar))
  }
  return inset + 14
}

function visible(rect: DOMRect, top: number, bottom: number) {
  return rect.top >= top && rect.bottom <= bottom
}

function scrollByOffset(container: HTMLElement | null, offset: number, behavior: ScrollBehavior) {
  if (container) {
    const max = container.scrollHeight - container.clientHeight
    container.scrollTo({ top: Math.min(max, Math.max(0, container.scrollTop + offset)), behavior })
    return
  }
  window.scrollTo({ top: Math.max(0, window.scrollY + offset), behavior })
}

function reveal(target: HTMLElement) {
  const container = scrollContainer(target)
  const top = container ? container.getBoundingClientRect().top + 14 : stickyInset()
  const bottom = container ? container.getBoundingClientRect().bottom - 14 : window.innerHeight - 14
  const rect = target.getBoundingClientRect()
  if (!visible(rect, top, bottom)) {
    scrollByOffset(container, Math.max(0, rect.top - top - 6), fullMotion() ? 'smooth' : 'auto')
  }
}

function emphasize(target: HTMLElement) {
  target.setAttribute('tabindex', '-1')
  target.focus({ preventScroll: true })
  target.removeAttribute(LOCATED)
  void target.offsetWidth
  target.setAttribute(LOCATED, 'true')
  const previous = timers.get(target)
  if (previous) window.clearTimeout(previous)
  timers.set(target, window.setTimeout(() => target.removeAttribute(LOCATED), 1100))
}

// 统一处理可见、部分可见和容器内滚动；目标已可见时仍给出约一秒的轮廓与光晕反馈。
export function locateTarget(origin: HTMLElement, selector: string) {
  const root = origin.closest('.segmentation') ?? document
  const target = root.querySelector<HTMLElement>(selector)
  if (!target) return false
  reveal(target)
  emphasize(target)
  return true
}
