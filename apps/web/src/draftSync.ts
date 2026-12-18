import type { Draft } from './draftApi'
import type { DraftContent } from './projectApi'

export const quietPeriod = 800

export function retryDelay(failures: number) {
  return Math.min(1000 * 2 ** (failures - 1), 30000)
}

// 各阶段共用一个保存队列。比较完整图和布局，避免只改标签或只移图元时漏存。
export function sameContent(left: DraftContent, right: DraftContent) {
  return left.text === right.text && canonical([left.graph, left.layout]) === canonical([right.graph, right.layout])
}

// PostgreSQL 的 jsonb 会调整对象键顺序。比较完整请求时保留数组顺序，忽略对象键顺序。
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
  })
}

// 断线时写请求可能已经落库。只认相邻修订和当时发出的完整内容，不能拿后续编辑去比。
export function reconcile(base: Draft, sent: DraftContent | undefined, latest: Draft | null) {
  if (!latest) return base.etag ? 'conflict' : 'unchanged'
  if (latest.etag === base.etag) return 'unchanged'
  return matchesWrite(base, sent, latest) ? 'confirmed' : 'conflict'
}

function matchesWrite(base: Draft, sent: DraftContent | undefined, latest: Draft) {
  if (!sent || latest.revision !== base.revision + 1) return false
  return sameContent(sent, latest)
}

export type Recovery = {
  sent?: DraftContent
  retryAt: number
}

export type Editor = {
  base: Draft
  value: DraftContent
  saveAt: number
  reference?: DraftContent
}

export function openEditor(base: Draft, reference?: DraftContent): Editor {
  const value: DraftContent = { graph: base.graph, layout: base.layout }
  if (base.text !== undefined) value.text = base.text
  return { base, value, saveAt: 0, reference }
}

// 保存期间允许继续编辑。回执只推进服务器基线，不能把发请求时的区间写回编辑器。
export function acknowledge(editor: Editor, base: Draft): Editor {
  const saved = { ...editor, base }
  if (!changed(saved)) saved.reference = undefined
  return saved
}

function changed(editor?: Editor) {
  if (!editor) return false
  if (!editor.base.etag && editor.value.graph.spans.length) return true
  return !sameContent(editor.base, editor.value)
}

// 恢复核对优先于写入。网络失败后继续编辑不推迟核对，也不会缩短重试间隔。
export function plan(editor?: Editor, recovery?: Recovery) {
  const modified = changed(editor)
  const saveAt = modified ? editor?.saveAt : undefined
  return { modified, at: recovery?.retryAt ?? saveAt }
}
