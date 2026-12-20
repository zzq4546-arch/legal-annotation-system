import { ApiError, projectRequest, type DraftContent } from './projectApi'
import { sameContent } from './draftSync'

export type Draft = DraftContent & { revision: number; etag: string | null; manual_only?: boolean }

export function draftPath(assignment: string, progress: string) {
  return '/assignments/' + assignment + '/progress/' + progress + '/draft'
}

async function snapshot(response: Response, path: string): Promise<Draft> {
  const etag = response.headers.get('ETag')
  const data = await response.json()
  if (path.startsWith('/attempts/')) return editableAttempt(data, path, etag)
  if (path.startsWith('/personal/documents/')) return personalSnapshot(data, path, etag)
  return researchSnapshot(data, path, etag)
}

function personalSnapshot(data: Draft & { document_id: string }, path: string, etag: string | null): Draft {
  const { document_id, text, graph, layout, revision } = data
  if (path !== '/personal/documents/' + document_id || etag !== '"draft-' + document_id + '-r' + revision + '"' ||
      typeof text !== 'string' || !validSnapshot(revision, graph)) {
    throw new ApiError('无法核对个人标注版本，请重新读取。', 'INVALID_DRAFT_VERSION', 502)
  }
  return { graph, layout, text, revision, etag }
}

function researchSnapshot(data: Draft & { progress_id: string }, path: string, etag: string | null): Draft {
  const { graph, layout, revision, progress_id } = data
  // 即使连接中断后再读，也只能接受本次尝试的完整强标签。
  const expected = '"draft-' + progress_id + '-r' + revision + '"'
  if (!path.endsWith('/progress/' + progress_id + '/draft') || etag !== expected || !validSnapshot(revision, graph)) {
    throw new ApiError('草稿版本无法核对，请重新读取。', 'INVALID_DRAFT_VERSION', 502)
  }
  return { graph, layout, revision, etag }
}

function editableAttempt(data: Draft & { attempt_id: string; submitted_at: string | null }, path: string, etag: string | null) {
  if (data.submitted_at) throw new ApiError('本次已提交，请查看练习历史。', 'ATTEMPT_SUBMITTED', 409)
  return practiceSnapshot(data, path, etag)
}

function practiceSnapshot(data: Draft & { attempt_id: string }, path: string, etag: string | null): Draft {
  const { graph, layout, text, revision, attempt_id, manual_only } = data
  const expected = '"draft-' + attempt_id + '-r' + revision + '"'
  if (path !== '/attempts/' + attempt_id || etag !== expected || typeof text !== 'string' || !validSnapshot(revision, graph)) {
    throw new ApiError('无法核对个人练习版本，请重新读取。', 'INVALID_ATTEMPT_VERSION', 502)
  }
  return { graph, layout, text, revision, etag, manual_only }
}

function validSnapshot(revision: number, graph: DraftContent['graph']) {
  return Number.isSafeInteger(revision) && revision > 0 && Array.isArray(graph?.spans)
}

export async function readDraft(project: string | null, path: string, signal: AbortSignal): Promise<Draft | null> {
  try {
    return await snapshot(await projectRequest(project, path, { signal }), path)
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.code === 'DRAFT_NOT_CREATED') return null
    throw error
  }
}

export async function saveDraft(project: string | null, path: string, base: Draft, data: DraftContent, signal: AbortSignal) {
  const response = base.etag
    ? await projectRequest(project, path, { method: project === null ? 'PUT' : 'PATCH', headers: { 'If-Match': base.etag }, data, signal })
    : await projectRequest(project, path, { method: 'POST', headers: { 'If-None-Match': '*' }, data, signal })
  const saved = await snapshot(response, path)
  if (saved.revision !== base.revision + 1 || !sameContent(saved, data)) {
    throw new ApiError('草稿回执与本次保存不一致，请重新核对。', 'UNEXPECTED_DRAFT', 502)
  }
  return saved
}
