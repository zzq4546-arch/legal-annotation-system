import assert from 'node:assert/strict'
import test from 'node:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = 'src'
const codeFiles = readdirSync(root).filter(name => /\.(tsx?|css)$/.test(name))
const text = codeFiles.map(name => readFileSync(join(root, name), 'utf8')).join('\n')
const forbidden = [
  '未选择文件',
  'PDF / DOCX ≤ 10 MiB · UTF-8 TXT ≤ 2 MiB',
  '最多 20 份，共 50 MiB',
  '上传并开始解析',
  '后端和数据库连接正常',
  '上次检查时间',
  '正在检查连接',
  '首次设置或找回密码',
  '停止编辑 0.8 秒后自动保存',
]

test('常驻的开发者说明和旧上传文案不会回流', () => {
  for (const phrase of forbidden) assert.equal(text.includes(phrase), false, '仍包含: ' + phrase)
  assert.equal(/small\s*\{[^}]*display\s*:\s*none/.test(text), false, '不得用隐藏全部 small 代替文案审查')
  assert.equal(/window\.alert\s*\(/.test(text), false, '不使用会打断操作的原生提示弹窗')
})

test('所有文件选择都经过统一的 FilePicker 组件', () => {
  const inputs = codeFiles.filter(name => name.endsWith('.tsx') && /<input[^>]*type=["']file["']/.test(readFileSync(join(root, name), 'utf8')))
  assert.deepEqual(inputs, ['FilePicker.tsx'])
})
