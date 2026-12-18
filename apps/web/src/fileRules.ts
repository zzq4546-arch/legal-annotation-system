export type Signature = 'pdf' | 'zip'
export type FileKind = {
  ext: string
  label: string
  maxBytes?: number
  tooLarge?: string
  signature?: Signature
  text?: boolean
}
export type FilePolicy = {
  kinds: FileKind[]
  maxCount?: number
  countMessage?: string
  maxTotalBytes?: number
  totalMessage?: string
}
export type FilesResult = { files: File[]; error: string }

const MiB = 1024 * 1024
const DOCUMENT_KINDS: FileKind[] = [
  { ext: 'pdf', label: 'PDF', maxBytes: 10 * MiB, tooLarge: '文件过大，请选择不超过 10 MB 的 PDF 文件', signature: 'pdf' },
  { ext: 'docx', label: 'DOCX', maxBytes: 10 * MiB, tooLarge: '文件过大，请选择不超过 10 MB 的 DOCX 文件', signature: 'zip' },
  { ext: 'txt', label: 'TXT', maxBytes: 2 * MiB, tooLarge: '文本文件过大，请选择不超过 2 MB 的文件', text: true },
]
const ARCHIVE_KINDS: FileKind[] = [
  { ext: 'zip', label: 'ZIP', maxBytes: 100 * MiB, tooLarge: '文件过大，请选择不超过 100 MB 的压缩包', signature: 'zip' },
  { ext: 'json', label: 'JSON', maxBytes: 10 * MiB, tooLarge: '文件过大，请选择不超过 10 MB 的旧版文件', text: true },
]

export function extension(name: string) {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

function formatLabels(labels: string[]) {
  if (labels.length <= 1) return labels[0] ?? ''
  return labels.slice(0, -1).join('、') + ' 或 ' + labels.at(-1)
}

function unsupported(policy: FilePolicy) {
  return '暂不支持该文件格式，请选择 ' + formatLabels(policy.kinds.map(kind => kind.label))
}

function oversized(file: File, kind: FileKind) {
  if (kind.maxBytes === undefined || file.size <= kind.maxBytes) return ''
  return kind.tooLarge ?? '文件过大，请减少文件后重试'
}

async function readBytes(file: File, start: number, end?: number) {
  try {
    return new Uint8Array(await file.slice(start, end).arrayBuffer())
  } catch {
    return null
  }
}

function pdfHead(bytes: Uint8Array) {
  return String.fromCharCode(...bytes.slice(0, 5)) === '%PDF-'
}

function zipHead(bytes: Uint8Array) {
  return String.fromCharCode(...bytes.slice(0, 4)) === 'PK\x03\x04'
}

function hasSignature(kind: FileKind, bytes: Uint8Array) {
  if (kind.signature === 'pdf') return pdfHead(bytes)
  return zipHead(bytes)
}

async function inspectSignature(file: File, kind: FileKind) {
  const bytes = await readBytes(file, 0, 5)
  if (!bytes) return '无法读取该文件，请检查文件是否完整'
  return hasSignature(kind, bytes) ? '' : '无法读取该文件，请检查文件是否完整'
}

async function inspectText(file: File) {
  const bytes = await readBytes(file, 0)
  if (!bytes) return '无法读取该文件，请检查文件是否完整'
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return text.trim() ? '' : '文件内容为空，请重新选择'
  } catch {
    return '无法识别文本编码，请转换为 UTF-8 后重试'
  }
}

async function inspectContent(file: File, kind: FileKind) {
  if (kind.signature) return inspectSignature(file, kind)
  if (kind.text) return inspectText(file)
  return ''
}

async function inspectFile(file: File, policy: FilePolicy) {
  const kind = policy.kinds.find(item => item.ext === extension(file.name))
  if (!kind) return unsupported(policy)
  const tooLarge = oversized(file, kind)
  if (tooLarge) return tooLarge
  if (file.size === 0) return '文件内容为空，请重新选择'
  return inspectContent(file, kind)
}

function countProblem(files: File[], policy: FilePolicy) {
  if (policy.maxCount === undefined || files.length <= policy.maxCount) return ''
  return policy.countMessage ?? '所选文件数量超过限制，请减少文件'
}

function totalProblem(files: File[], policy: FilePolicy) {
  const total = files.reduce((sum, file) => sum + file.size, 0)
  if (policy.maxTotalBytes === undefined || total <= policy.maxTotalBytes) return ''
  return policy.totalMessage ?? '所选文件总大小超过限制，请减少文件'
}

function batchLimit(files: File[], policy: FilePolicy) {
  return countProblem(files, policy) || totalProblem(files, policy)
}

export async function validateFiles(files: File[], policy: FilePolicy): Promise<FilesResult> {
  const tooMany = batchLimit(files, policy)
  if (tooMany) return { files: [], error: tooMany }
  for (const file of files) {
    const error = await inspectFile(file, policy)
    if (error) return { files: [], error }
  }
  return { files, error: '' }
}

export function documentPolicy(multiple: boolean): FilePolicy {
  return {
    kinds: DOCUMENT_KINDS,
    maxCount: multiple ? 20 : 1,
    countMessage: multiple ? '一次最多上传 20 份文件' : '请选择一个文件',
    maxTotalBytes: multiple ? 50 * MiB : undefined,
    totalMessage: '所选文件总大小超过限制，请减少文件',
  }
}

export const guidePolicy: FilePolicy = {
  kinds: DOCUMENT_KINDS,
  maxCount: 1,
}

export const archivePolicy: FilePolicy = {
  kinds: ARCHIVE_KINDS,
  maxCount: 1,
}

export function fileTypeLabel(file: File) {
  return extension(file.name).toUpperCase() || '文件'
}
