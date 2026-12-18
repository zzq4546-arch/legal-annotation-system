import assert from 'node:assert/strict'
import test from 'node:test'
import { archivePolicy, documentPolicy, extension, fileTypeLabel, guidePolicy, validateFiles } from './src/fileRules.ts'

const MiB = 1024 * 1024
const txt = (name, content = '正文') => new File([content], name, { type: 'text/plain' })
const fake = (name, size, content = '正文') => {
  const bytes = new TextEncoder().encode(content).buffer
  return { name, size, slice: () => ({ arrayBuffer: async () => bytes }) }
}

test('单文件格式、空文件、签名与 UTF-8 异常给出明确提示', async () => {
  const policy = documentPolicy(false)
  assert.equal((await validateFiles([txt('notes.md')], policy)).error, '暂不支持该文件格式，请选择 PDF、DOCX 或 TXT')
  assert.equal((await validateFiles([new File([], 'empty.txt')], policy)).error, '文件内容为空，请重新选择')
  assert.equal((await validateFiles([new File([new Uint8Array([0xff, 0xfe])], 'bad.txt')], policy)).error, '无法识别文本编码，请转换为 UTF-8 后重试')
  assert.equal((await validateFiles([new File(['broken'], 'broken.pdf')], policy)).error, '无法读取该文件，请检查文件是否完整')
  const valid = await validateFiles([new File(['%PDF-1.7 test'], 'ok.pdf')], policy)
  assert.equal(valid.error, '')
  assert.equal(valid.files[0].name, 'ok.pdf')
})

test('格式和大小上限与后端规则一致且文案明确', async () => {
  const policy = documentPolicy(false)
  assert.equal((await validateFiles([fake('big.pdf', 10 * MiB + 1)], policy)).error, '文件过大，请选择不超过 10 MB 的 PDF 文件')
  assert.equal((await validateFiles([fake('big.docx', 10 * MiB + 1)], policy)).error, '文件过大，请选择不超过 10 MB 的 DOCX 文件')
  assert.equal((await validateFiles([fake('big.txt', 2 * MiB + 1)], policy)).error, '文本文件过大，请选择不超过 2 MB 的文件')
  assert.equal((await validateFiles([fake('edge.txt', 2 * MiB)], policy)).error, '')
})

test('批量数量与总容量限制在读取内容前拦截', async () => {
  const many = Array.from({ length: 21 }, (_, i) => txt('f' + i + '.txt'))
  assert.equal((await validateFiles(many, documentPolicy(true))).error, '一次最多上传 20 份文件')
  const limited = { kinds: [{ ext: 'txt', label: 'TXT' }], maxTotalBytes: 10, totalMessage: '所选文件总大小超过限制，请减少文件' }
  assert.equal((await validateFiles([txt('a.txt', '123456'), txt('b.txt', '123456')], limited)).error, '所选文件总大小超过限制，请减少文件')
})

test('归档与指南沿用同一校验入口和格式范围', async () => {
  assert.equal((await validateFiles([txt('guide.md')], guidePolicy)).error, '暂不支持该文件格式，请选择 PDF、DOCX 或 TXT')
  const archive = await validateFiles([txt('legacy.json', '{}')], archivePolicy)
  assert.equal(archive.error, '')
  assert.equal((await validateFiles([txt('legacy.json', '{}')], archivePolicy)).files[0].name, 'legacy.json')
  assert.equal((await validateFiles([new File(['not a zip'], 'bad.zip')], archivePolicy)).error, '无法读取该文件，请检查文件是否完整')
  assert.equal(extension('A.PDF'), 'pdf')
  assert.equal(fileTypeLabel(txt('long-name.txt')), 'TXT')
})
