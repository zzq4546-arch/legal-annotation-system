import { useLayoutEffect, useState } from 'react'
import { readDraft, saveDraft, type Draft } from './draftApi'
import {
  acknowledge, openEditor, plan, quietPeriod, reconcile, type Editor, type Recovery,
} from './draftSync'
import { useDraftRequest, useRecovery, useSaveTimer } from './useDraftSync'
import { ApiError, message, type DraftContent } from './projectApi'
import type { Segment } from './segments'

type Conflict = { latest?: Draft }
type Problem = { error?: string; rejection?: string; stale?: string }

function problem(cause: unknown): Problem {
  const text = message(cause)
  if (!(cause instanceof ApiError)) return { error: text }
  if (cause.code === 'PROGRESS_STALE') return { stale: text }
  if ([401, 403, 404, 409].includes(cause.status)) return { rejection: text }
  return { error: text }
}

function temporary(cause: unknown) {
  if (!(cause instanceof ApiError)) return true
  return cause.code === 'CSRF_INVALID' || cause.status >= 500 || [408, 429].includes(cause.status)
}

function versionConflict(cause: unknown) {
  return cause instanceof ApiError && cause.status === 412
}

// 每个工作台只绑定一个项目、分派和尝试。切换资源时 Tasks 用 key 卸载旧实例。
export function useDraft(project: string | null, path: string, initial: DraftContent | null, blocked: boolean) {
  const [editor, update] = useState<Editor>()
  const [issue, setIssue] = useState<Problem>({})
  const [conflict, setConflict] = useState<Conflict>()
  const { activity, run } = useDraftRequest(blocked, cause => setIssue(problem(cause)))
  const recovery = useRecovery()

  function restore(draft: Draft, reference?: DraftContent) {
    update(openEditor(draft, reference))
    setConflict(undefined)
    recovery.reset()
    setIssue({})
  }

  function load() {
    return run('loading', async signal => {
      const draft = await readDraft(project, path, signal)
      if (signal.aborted) return
      if (draft) restore(draft)
      else if (initial) restore({ ...initial, revision: 0, etag: null })
      else throw new Error('未找到练习副本')
    })
  }

  // 切回窗口复查权限时分派对象会更新，不能因此重新载入草稿。
  useLayoutEffect(() => {
    if (!blocked && activity === 'loading') void load()
  }, [project, path, blocked, activity])

  function edit(segments: Segment[]) {
    if (!editor) return
    change({ ...editor.value, graph: { ...editor.value.graph, spans: segments } })
  }

  function change(value: DraftContent) {
    const saveAt = Date.now() + quietPeriod
    update(current => current && { ...current, value, saveAt })
    setIssue({})
  }

  function confirm(draft: Draft) {
    update(current => current && acknowledge(current, draft))
    recovery.reset()
  }

  function showConflict(latest: Draft | null) {
    recovery.reset()
    setConflict({ latest: latest ?? undefined })
    if (!latest) setIssue({ error: '未找到可供对照的草稿，请重新核对。' })
  }

  async function compare(signal: AbortSignal) {
    setIssue({})
    setConflict({})
    const latest = await readDraft(project, path, signal)
    if (!signal.aborted) showConflict(latest)
  }

  function writeFailure(cause: unknown, value: DraftContent, signal: AbortSignal) {
    if (signal.aborted) return
    if (versionConflict(cause)) return compare(signal)
    if (!temporary(cause)) throw cause
    recovery.retry(value)
  }

  async function write({ base, value }: Editor, signal: AbortSignal) {
    try {
      const draft = await saveDraft(project, path, base, value, signal)
      if (!signal.aborted) confirm(draft)
    } catch (cause) {
      return writeFailure(cause, value, signal)
    }
  }

  // GET 同一路径也会校验本人权限和当前尝试。直到核对完成，不能用猜测的版本补写。
  function resolve(base: Draft, pending: Recovery, latest: Draft | null) {
    const result = reconcile(base, pending.sent, latest)
    if (result === 'conflict') showConflict(latest)
    else if (result === 'confirmed' && latest) confirm(latest)
    else recovery.resume()
  }

  async function check(base: Draft, pending: Recovery, signal: AbortSignal) {
    try {
      const latest = await readDraft(project, path, signal)
      if (!signal.aborted) resolve(base, pending, latest)
    } catch (cause) {
      if (!temporary(cause)) throw cause
      if (!signal.aborted) recovery.retry(pending.sent)
    }
  }

  const locked = blocked || !!conflict || !!issue.stale || !!issue.rejection
  const state = controls(editor, locked, activity, recovery)

  function save() {
    if (!editor || !state.canSave) return
    setIssue({})
    const pending = recovery.pending
    if (pending) return run('checking', signal => check(editor.base, pending, signal))
    return run('saving', signal => write(editor, signal))
  }

  useSaveTimer(state.canSave && !issue.error, state.at, save)

  return {
    ...state, ...issue, activity, conflict, locked, offline: recovery.offline, recovery: recovery.pending,
    edit, change, load, save, restore,
    compare: () => run('comparing', compare),
    redo: (latest: Draft) => restore(latest, editor?.value),
    dismissReference: () => update(current => current && { ...current, reference: undefined }),
  }
}

type Activity = ReturnType<typeof useDraftRequest>['activity']

function controls(editor: Editor | undefined, locked: boolean, activity: Activity, recovery: ReturnType<typeof useRecovery>) {
  const { modified, at } = plan(editor, recovery.pending)
  const canSave = !locked && !recovery.offline && activity === 'idle' && at !== undefined
  return {
    ...localView(editor), at, canSave, modified,
    dirty: modified || needsWarning(editor, activity, recovery.pending),
  }
}

function localView(editor?: Editor) {
  return { base: editor?.base, value: editor?.value, segments: editor?.value.graph.spans ?? [], reference: editor?.reference }
}

// 保存过程中即使撤销到旧基线，也要等回执或读回结果，才能判断是否仍需再存。
function needsWarning(editor: Editor | undefined, activity: Activity, pending?: Recovery) {
  const uncertain = activity === 'saving' || !!pending?.sent
  return uncertain || !!editor?.reference
}

export type DraftState = ReturnType<typeof useDraft>
