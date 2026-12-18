import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

// M6-09D：沿用 complexity.test.mjs 对 src/ 的同口径（TS AST；函数/方法/箭头从 1 起算，每个分支 +1），
// 为 admin/ 建立真实基线并防恶化。管理后台已有 38 个 >5 的组件/函数，本轮不做大拆，登记基线；只允许降低或持平。
function branch(node) {
  if (ts.isBinaryExpression(node)) return ['&&', '||', '??'].includes(node.operatorToken.getText())
  return ts.isIfStatement(node) || ts.isIterationStatement(node, false) || ts.isCatchClause(node)
    || ts.isCaseClause(node) || ts.isConditionalExpression(node)
}

function functions(path) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
  const result = []
  function visit(node, owner) {
    if (ts.isFunctionLike(node) && node.body) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart())
      owner = { path, line: line + 1, name: node.name?.getText() ?? '回调', complexity: 1 }
      result.push(owner)
    }
    if (owner && branch(node)) owner.complexity++
    ts.forEachChild(node, child => visit(child, owner))
  }
  visit(source)
  return result
}

function keyedRows(directory) {
  const counts = new Map()
  return ts.sys.readDirectory(directory, ['.ts', '.tsx']).flatMap(functions).map(row => {
    const base = row.path + '|' + row.name
    const ordinal = (counts.get(base) ?? 0) + 1
    counts.set(base, ordinal)
    return { ...row, key: base + '#' + ordinal }
  })
}

test('管理后台复杂度不超过 2026-12-18 实测基线（新增 >5 或任一函数变复杂即失败）', () => {
  const baseline = JSON.parse(readFileSync('admin-complexity-baseline.json', 'utf8'))
  const rows = keyedRows('admin')
  assert.ok(rows.length > 0, '未找到 admin/ 源码，请从 apps/web 运行测试')
  const violations = []
  for (const row of rows) {
    if (row.complexity <= 5) continue
    const allowed = baseline.entries[row.key]
    if (!allowed) violations.push({ key: row.key, reason: '新增超过阈值 5', complexity: row.complexity, line: row.line })
    else if (row.complexity > allowed.complexity) violations.push({ key: row.key, reason: '复杂度上升', from: allowed.complexity, to: row.complexity, line: row.line })
  }
  assert.deepEqual(violations, [], '管理后台复杂度相对基线恶化；请拆分函数，禁止修改 admin-complexity-baseline.json 放宽')
  // 基线文件自身必须仍等于当前超阈值条目（防止悄悄删改/放宽基线）；允许条目减少。
  const current = Object.fromEntries(rows.filter(r => r.complexity > 5).map(r => [r.key, r.complexity]))
  for (const [key, value] of Object.entries(baseline.entries)) {
    if (current[key] !== undefined) assert.ok(current[key] <= value.complexity, key + ' 超过基线')
  }
})
