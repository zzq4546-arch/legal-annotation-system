import type { Segment, Span } from './segments'
import { useEffect, useState } from 'react'
import { csrfToken, request, type User } from './session'

export type Project = User['projects'][number]
export type Member = { user_id: string; login: string; capabilities: string[] }
export type GuideRef = { guide_version_id: string; version: string; rules_sha256: string }
export type Guide = GuideRef & { rules: { content?: string }; acknowledged_at: string | null }
export type { Span }
export type Extraction = { text: string; parser: string; locations: (Span & { label: string })[] }
export type Preview = Extraction & {
  suggested_reasoning_span: Span | null; original_sha256: string; extraction_sha256: string
  duplicate: DocumentRef | null
}
export type DocumentRef = { document_id: string; document_version_id: string; title: string; version_no: number }
export type Frozen = DocumentRef & {
  text: string; original_sha256: string; text_sha256: string; reasoning_span: Span
  metadata: { case_number?: string; case_type?: string }
}
export type Work = {
  work_item_id: string; title: string; stage: string; current_review_id: string | null; segment_review_id: string | null; lead_user_id: string; paused: boolean
  result_id: string | null; trial_reason: string | null
  review_history: { id: string; phase: string; status: string }[]
  read_count: number; guide_version_id: string; document_version_id: string
}
export type TrialInfo = { trial_reason: string | null; trial_feedback: string | null }
export type Task = TrialInfo & {
  assignment_id: string; task_title: string; document_title: string; work_item_stage: string
  my_progress: { progress_id: string; state: string; attempt: number; phase: string; submission_id: string | null; return_reason: string | null; segment_set_id: string | null }; guide_version_id: string
  paused: boolean; acknowledged: boolean
}
export type RelationType = 'S' | 'A' | 'J' | 'M' | 'I'
export type Relation = { id: string; type: RelationType; args: string[]; unit_id: string }
export type Unit = { id: string; name: string }
export type DraftContent = {
  // 只有练习副本包含可编辑正文，正式草稿仍只提交图和布局。
  text?: string
  graph: {
    schema_version: '2.0'; document_version_id: string; guide_version_id: string
    offset_unit: 'utf16'; spans: Segment[]; units: Unit[]; relations: Relation[]
  }
  layout: Record<string, unknown>
}
export type Assignment = TrialInfo & {
  assignment_id: string; document: Frozen; guide: GuideRef; my_progress: Task['my_progress']
  work_item_stage: string; may_edit: boolean; may_submit: boolean
  history: { submission_id: string; phase: string; attempt: number }[]
  initial_draft: DraftContent | null
}

export const labels: Record<string, string> = {
  MANAGE_WORK: '管理任务', ANNOTATE: '标注', LEAD_REVIEW: '主裁', EXPORT: '导出', TEACH: '管理班级', PUBLISH_EXAMPLES: '发布样例',
}

type Options = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD'
  data?: object
  key?: string
  headers?: Record<string, string>
  signal?: AbortSignal
}
type Page<T> = { items: T[]; next_cursor: string | null }

export class ApiError extends Error {
  constructor(message: string, readonly code: string, readonly status: number) {
    super(message)
  }
}

function requiresCsrf(method: Options['method']) {
  return method !== undefined && method !== 'HEAD'
}

async function prepare({ method, data, key, headers: extra, signal }: Options) {
  const headers = new Headers(extra)
  if (requiresCsrf(method)) headers.set('X-CSRF-Token', await csrfToken(signal))
  if (key) headers.set('Idempotency-Key', key)
  const body = data instanceof FormData ? data : JSON.stringify(data)
  if (typeof body === 'string') headers.set('Content-Type', 'application/json')
  return { method, headers, body, signal }
}

// 草稿还要读取响应头里的 ETag。普通接口继续用下方的 api 直接拿到数据。
export async function projectRequest(project: string | null, path: string, options: Options = {}) {
  const prefix = project !== null ? '/projects/' + project : path.startsWith('/personal/') ? '' : '/practice'
  const response = await request(prefix + path, await prepare(options))
  if (response.status === 401) window.dispatchEvent(new Event('session-expired'))
  if (!response.ok) {
    const error = await response.json().catch(() => ({}))
    throw new ApiError(failureText(response, error.message), error.code, response.status)
  }
  return response
}

function failureText(response: Response, message?: string) {
  const id = response.headers.get('X-Request-ID')
  if (response.status >= 500 && id) return '服务异常，请保留当前页面并稍后重试。请求编号 ' + id
  return message || '请求未完成，请稍后重试。'
}

export async function api<T>(project: string | null, path: string, options: Options = {}): Promise<T> {
  const response = await projectRequest(project, path, options)
  if (response.status === 204) return undefined as T
  // 有些成功操作（如撤销邀请）的控制器返回 200 空正文；不能把成功响应当成 JSON 解析失败。
  const text = await response.text()
  if (!text) return undefined as T
  return JSON.parse(text) as T
}

async function all<T>(project: string | null, path: string) {
  const items: T[] = []
  let cursor: string | null = null
  do {
    const url: string = path + '?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
    const page: Page<T> = await api(project, url)
    items.push(...page.items)
    cursor = page.next_cursor
  } while (cursor)
  return items
}

export function message(error: unknown) {
  return error instanceof ApiError ? error.message : '暂时无法连接服务，请检查网络后重试。'
}

// 页面切换时忽略旧请求。成功拿到空列表与请求失败分别显示。
export function useList<T>(project: string | null, path: string) {
  const [items, setItems] = useState<T[]>([])
  const [status, setStatus] = useState('加载中…')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    let active = true
    setStatus('加载中…')
    all<T>(project, path).then(rows => {
      if (!active) return
      setItems(rows)
      setStatus('')
    }).catch(error => {
      if (active) {
        setItems([])
        setStatus(message(error))
      }
    })
    return () => { active = false }
  }, [project, path, revision])
  return { items, status, refresh: () => setRevision(n => n + 1) }
}

export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (cause) {
      setError(message(cause))
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, run, clear: () => setError('') }
}

// 连接中断时保留请求体和原键，重试不会创建第二份资源。
export function useCreation<T>(
  project: string | null, path: string, done: (value: T) => void, onConflict?: (code: string) => void,
) {
  const action = useAction()
  const [pending, setPending] = useState<Options>()
  function send(data?: object) {
    const input: Options = pending ?? { method: 'POST', data, key: crypto.randomUUID() }
    return action.run(async () => {
      setPending(input)
      try {
        const value = await api<T>(project, path, input)
        setPending(undefined)
        done(value)
      } catch (error) {
        if (error instanceof ApiError && error.status < 500) {
          setPending(undefined)
          if (error.status === 409) onConflict?.(error.code)
        }
        throw error
      }
    })
  }
  return { ...action, pending: Boolean(pending), send }
}
