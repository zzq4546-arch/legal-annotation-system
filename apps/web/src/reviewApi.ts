import { api, projectRequest, type DraftContent, type Frozen } from './projectApi'
import type { Issue } from './adjudication'
import type { Snapshot } from './Submit'
import type { ComparisonRow } from './FinalComparison'
import { choices, expression, type Graph } from './relations'
import { numbers } from './labels'

export type Metric = { metric_version: string; matched: number; denominator: number; passes: boolean }
export type ExpertEvent = {
  case_id: string; author_id: string; recorded_at: string; revision: number
} & (
  | { step: 'OPEN'; details: { object_key: string; question: string; basis: string } }
  | { step: 'OPINION'; details: { participants: string; meeting_date: string; opinion: string } }
  | { step: 'RESOLVE'; details: { adopted: boolean; reason: string } }
)

export type Review = {
  work_item_id: string; expert_events: ExpertEvent[]; diagram_checked_revision: number | null; trial_reason: string | null
  review_id: string; phase: string; status: string; revision: number; input_sha256: string
  document: Frozen; segmentation_metric: Metric | null
  comparison: ComparisonRow[]; issues: Issue[]; candidate: DraftContent | null
  reason: string | null; impact_sha256: string
  impact: { progress_id: string; slot: number; phase: string; attempt: number; submission_id: string | null }[]
  inputs: { assignment_id: string; submission_id: string }[]
}
export type Material = { review: Review; copies: Snapshot[]; names: Map<string,string>[]; tag: string }

export function descriptions(graph: Graph) {
  const index = choices(graph)
  const names = numbers(graph.spans)
  const result = new Map(graph.spans.map((s,i) => [s.id, names[i] + ' · ' + s.label]))
  for (const r of graph.relations) result.set(r.id,index.get(r.id)!.name + ' · ' + expression(r.id,index))
  return result
}

const stages: Record<string, string> = {
  TRIAL_COMPLETED: '试标已完成',
  PREPARING: '准备中', SEGMENTING: '独立切分', SEGMENT_REVIEW: '切分审查', LABELING: '独立标要素',
  LABEL_REVIEW: '要素复核', RELATING: '关系与图示', FINAL_REVIEW: '待终审', FINALIZED: '已定稿', ARCHIVED: '已归档',
}
export const stageName = (stage: string) => stages[stage] ?? stage

async function reviewResponse(response: Response, id: string) {
  const tag = response.headers.get('ETag')
  const review: Review = await response.json()
  if (!tag || review.review_id !== id) throw new Error('审查版本不匹配')
  return { review, tag }
}

export async function loadReview(project: string, id: string, signal: AbortSignal): Promise<Material> {
  const response = await projectRequest(project, '/reviews/' + id, { signal })
  const { review, tag } = await reviewResponse(response,id)
  const copies = await Promise.all(review.inputs.map(input =>
    api<Snapshot>(project, '/submissions/' + input.submission_id, { signal })))
  const names = review.phase === 'RELATING' ? copies.map(c => descriptions(c.graph)) : []
  return { review, copies, names, tag }
}

export async function reviewAction(project: string, source: Material, action: string, fields: object) {
  const { review_id, input_sha256 } = source.review
  const response = await projectRequest(project,'/reviews/' + review_id + '/' + action,{
    method:'POST', headers:{ 'If-Match':source.tag }, data:{ ...fields,input_sha256 },
  })
  return { ...source, ...await reviewResponse(response,review_id) }
}

// 同一审查的两份来源不可变。保存成功和冲突核对都只需更新审查本身。
export async function candidateRequest(project: string, source: Material, data?: object): Promise<Material> {
  const id = source.review.review_id
  const options = data ? { method: 'PATCH' as const, headers: { 'If-Match': source.tag }, data } : {}
  const response = await projectRequest(project,'/reviews/' + id + (data ? '/draft' : ''),options)
  return { ...source, ...await reviewResponse(response,id) }
}
