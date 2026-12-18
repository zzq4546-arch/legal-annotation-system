import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

// 沿用 docs/STATUS.md 教学重构的口径。每个函数从 1 起算，嵌套回调有自己的计数。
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

test('前端源码单函数复杂度保持在 M2-02 峰值 5 以内', () => {
  const rows = ts.sys.readDirectory('src', ['.ts', '.tsx']).flatMap(functions)
  assert.ok(rows.length > 0, '未找到前端源码，请从 apps/web 运行测试')
  assert.deepEqual(rows.filter(row => row.complexity > 5), [])
})
