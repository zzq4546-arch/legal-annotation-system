import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import pg from 'pg'
import { lab } from './lab.mjs'
import { migrate } from '../release.mjs'
import { prepare, service, session, until, base } from './service.mjs'

const OUT = resolve(process.env.M608_ROUNDTRIP_DIR || resolve(import.meta.dirname, '../../../.local/m608-accept/roundtrip'))
mkdirSync(OUT, { recursive: true })
const sha = b => createHash('sha256').update(b).digest('hex')
const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v
function diffValues(a, b, at = '') {
  if (JSON.stringify(canonical(a)) === JSON.stringify(canonical(b))) return []
  if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    if (Array.isArray(a) && a.length !== b.length) return [{ path: at, reason: 'array-length', source: a.length, imported: b.length }]
    return keys.flatMap(k => diffValues(a[k], b[k], at ? at + '.' + k : k))
  }
  return [{ path: at, source: a, imported: b }]
}
function unpack(bytes) {
  const files = new Map()
  const end = bytes.length - 22
  assert.equal(bytes.readUInt32LE(end), 0x06054b50)
  let entry = bytes.readUInt32LE(end + 16)
  for (let i = 0; i < bytes.readUInt16LE(end + 10); i++) {
    assert.equal(bytes.readUInt32LE(entry), 0x02014b50)
    const length = bytes.readUInt16LE(entry + 28)
    const name = bytes.toString('utf8', entry + 46, entry + 46 + length)
    assert.ok(!files.has(name) && !name.includes('..') && !name.startsWith('/'))
    const local = bytes.readUInt32LE(entry + 42)
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28)
    files.set(name, inflateRawSync(bytes.subarray(start, start + bytes.readUInt32LE(entry + 20))))
    entry += 46 + length + bytes.readUInt16LE(entry + 30) + bytes.readUInt16LE(entry + 32)
  }
  return { files, manifest: JSON.parse(files.get('manifest.json')) }
}
let archiveBytes, source, archiveInfo

// 环境 A：现有隔离合成库中取一份已签发、含复杂关系/非命题的定稿，按真实 API 导出 JSON、Excel、图示、正式研究 ZIP。
await lab(async ctx => {
  await prepare(ctx.db, ctx.accounts)
  const { rows: [chosen] } = await ctx.db.query("SELECT id FROM final_results WHERE project_id=$1 AND jsonb_array_length(graph->'relations')>0 ORDER BY (SELECT count(*) FROM jsonb_array_elements(graph->'spans') s WHERE s->>'kind'='non_proposition') DESC, jsonb_array_length(graph->'relations') DESC, signed_at LIMIT 1", [ctx.accounts.project])
  assert(chosen, '找不到可用于往返的已签发定稿')
  const resultId = chosen.id
  await service(ctx, ctx.port, async () => {
    const manager = await session(ctx.accounts, 'manager')
    const root = '/api/v1/projects/' + ctx.accounts.project
    const jsonRes = await manager.api.get(base + root + '/results/' + resultId + '/export'); assert.equal(jsonRes.status(), 200)
    const jsonBytes = await jsonRes.body()
    const xlsxRes = await manager.api.get(base + root + '/results/' + resultId + '/export.xlsx'); assert.equal(xlsxRes.status(), 200)
    const xlsxBytes = await xlsxRes.body()
    const visuals = {}
    for (const fmt of ['svg', 'png', 'jpg']) {
      const r = await manager.api.get(base + root + '/results/' + resultId + '/figures/all/' + fmt)
      assert.equal(r.status(), 200, '图示导出失败 ' + fmt); visuals[fmt] = await r.body()
    }
    const job = await manager.write('/exports', { mode: 'RESEARCH', prefix: 'M6-08往返', result_ids: [resultId] }, 202, randomUUID())
    const ready = await until(async () => { const j = await manager.get('/jobs/' + job.id); assert.notEqual(j.state, 'FAILED', j.failure); return j.state === 'READY' && j })
    const zipRes = await manager.api.get(base + root + '/exports/' + ready.id + '/download'); assert.equal(zipRes.status(), 200)
    archiveBytes = await zipRes.body(); assert.equal(sha(archiveBytes), ready.sha256)
    writeFileSync(join(OUT, 'result.json'), jsonBytes)
    writeFileSync(join(OUT, 'result.xlsx'), xlsxBytes)
    writeFileSync(join(OUT, 'result.svg'), visuals.svg)
    writeFileSync(join(OUT, 'result.png'), visuals.png)
    writeFileSync(join(OUT, 'result.jpg'), visuals.jpg)
    writeFileSync(join(OUT, 'research.zip'), archiveBytes)
    const { files, manifest } = unpack(archiveBytes)
    assert.equal(manifest.mode, 'RESEARCH'); assert.deepEqual(manifest.items.map(x => x.result_id), [resultId])
    archiveInfo = { resultId, zipBytes: archiveBytes.length, zipSha256: sha(archiveBytes), files: [...files.keys()], manifest }
    source = JSON.parse(jsonBytes.toString('utf8'))
    await manager.api.dispose()
  })
  console.log('ENV A exported', JSON.stringify({ resultId, zipBytes: archiveBytes.length, files: archiveInfo.files.length }))
})

// 环境 B：第二个独立 lab 副本，清空 public schema，由正式 Flyway 迁移链从零升到当前版本（V25），再仅建立必要登录身份/空项目。
await lab(async ctx => {
  const { rows: [oldUser] } = await ctx.db.query("SELECT login,password_hash FROM users WHERE login='manager'")
  await ctx.db.query('DROP SCHEMA public CASCADE')
  await ctx.db.query('CREATE SCHEMA public')
  await ctx.db.query('ALTER SCHEMA public OWNER TO annotation_owner')
  await ctx.db.query('GRANT USAGE ON SCHEMA public TO annotation_app')
  // 正式迁移链（V1…V25），不再手造 flyway_schema_history；V24/V25 的占位符、触发器、CHECK 与审计全部由 Flyway 执行。
  migrate({ LAS_JDBC: 'jdbc:postgresql://127.0.0.1:' + ctx.port + '/annotation_rehearsal', LAS_OWNER_PASSWORD: ctx.secrets.owner })
  const { rows: [schema] } = await ctx.db.query('SELECT version FROM runtime_schema')
  assert.match(schema.version, /^2[45]$/, '正式迁移后数据库应至少为 V24/V25，实际 ' + schema.version)
  const { rows: [newUser] } = await ctx.db.query('INSERT INTO users(login,password_hash) VALUES ($1,$2) RETURNING id', [oldUser.login, oldUser.password_hash])
  const { rows: [project] } = await ctx.db.query("INSERT INTO projects(name) VALUES ('M6-08 空白环境B') RETURNING id")
  await ctx.db.query('INSERT INTO project_members(project_id,user_id,can_manage,can_annotate,can_review,can_export,can_teach,can_publish_examples) VALUES ($1,$2,true,true,true,true,true,true)', [project.id, newUser.id])
  const appc = new pg.Client({ host: '127.0.0.1', port: ctx.port, database: 'annotation_rehearsal', user: 'annotation_app', password: ctx.secrets.app })
  await appc.connect()
  try { const chk = await appc.query('SELECT count(*)::int n FROM users'); assert.equal(chk.rows[0].n, 1, 'app 账号无法读取新建用户'); const m = await appc.query('SELECT can_manage FROM project_members WHERE project_id=$1', [project.id]); assert.equal(m.rows[0].can_manage, true) } finally { await appc.end() }
  const accountsB = { ...ctx.accounts, project: project.id, 'manager.id': newUser.id }
  let imported
  await service(ctx, ctx.port, async () => {
    const manager = await session(accountsB, 'manager')
    const pre = await manager.write('/reimports/preflight', { file: { name: 'M6-08往返.zip', mimeType: 'application/zip', buffer: archiveBytes } }, 200)
    assert(pre.id, '预检未生成计划'); assert.equal(pre.source_sha256, sha(archiveBytes))
    assert.equal(pre.items.length, 1); assert.equal(pre.items[0].status, 'NEW'); assert.equal(pre.items[0].source_id, source.result.result_id)
    const saved = await manager.write('/reimports/' + pre.id + '/commit', { digest: pre.digest }, 200)
    assert.equal(saved.length, 1)
    imported = await manager.get('/reimports/' + saved[0])
    const again = await manager.write('/reimports/preflight', { file: { name: 'M6-08往返.zip', mimeType: 'application/zip', buffer: archiveBytes } }, 200)
    assert(again.items.every(i => i.status === 'DUPLICATE'))
    const resultsAfter = await manager.get('/results')
    assert.equal((resultsAfter.items || resultsAfter).length, 0, '空白项目不应出现原项目定稿列表')
    await manager.api.dispose()
  })
  const { files, manifest } = unpack(archiveBytes)
  const dir = 'items/' + source.result.result_id + '/'
  const expected = {
    source_id: source.result.result_id,
    document: JSON.parse(files.get(dir + 'document.json')),
    graph: JSON.parse(files.get(dir + 'graph.json')),
    layout: JSON.parse(files.get(dir + 'layout.json')),
    guide: manifest.items[0].guide,
    rules: JSON.parse(files.get('guides/' + manifest.items[0].guide.guide_version_id + '/rules.json')),
    provenance: JSON.parse(files.get(dir + 'result.json')),
  }
  writeFileSync(join(OUT, 'imported-sample.json'), JSON.stringify(imported, null, 2))
  const fieldDiff = []
  for (const k of Object.keys(expected)) {
    const semanticEqual = JSON.stringify(canonical(imported[k])) === JSON.stringify(canonical(expected[k]))
    const rawEqual = JSON.stringify(imported[k]) === JSON.stringify(expected[k])
    fieldDiff.push({ field: k, equal: semanticEqual, rawSerializationEqual: rawEqual, differences: diffValues(expected[k], imported[k]), sourceType: Array.isArray(expected[k]) ? 'array' : typeof expected[k], importedType: Array.isArray(imported[k]) ? 'array' : typeof imported[k] })
  }
  // 独立来源对象（来源归档文件）必须保留；同时与原始 JSON 导出的图/布局/文书对照。
  const jsonDiff = {
    graphEqual: JSON.stringify(imported.graph) === JSON.stringify(source.graph),
    layoutEqual: JSON.stringify(imported.layout) === JSON.stringify(source.layout),
    documentTextEqual: imported.document.text === source.document?.text,
  }
  const counts = g => ({
    spans: g.spans.length, propositions: g.spans.filter(x => x.kind === 'proposition').length,
    nonPropositions: g.spans.filter(x => x.kind === 'non_proposition').length,
    relations: g.relations.length, units: g.units.length,
  })
  const report = {
    finishedAt: new Date().toISOString(), archive: { bytes: archiveInfo.zipBytes, sha256: archiveInfo.zipSha256, files: archiveInfo.files.length },
    envB: { flywayVersion: schema.version, migrationMode: 'Flyway migrate V1→latest（非手造历史）', sourceResultId: source.result.result_id, importedSampleKeys: Object.keys(imported) },
    sourceCounts: counts(expected.graph), importedCounts: counts(imported.graph),
    fieldDiff, differenceFields: fieldDiff.filter(x => !x.equal).map(x => x.field),
    jsonDiff,
    rawKeyOrderDifferences: fieldDiff.filter(x => x.equal && !x.rawSerializationEqual).map(x => x.field),
    semanticDifferences: fieldDiff.flatMap(x => x.differences),
    researchSemanticDifferences: fieldDiff.filter(x => !x.equal).length,
    reExportSupported: false,
    explanation: '重新导入按正式契约只生成只读历史样本；当前没有从历史样本再次签发或再次导出的 API。研究语义以原始归档文件与导入样本逐字段一致为判定，且 JSON/Excel/图示原文件保存在归档包中。',
  }
  writeFileSync(join(OUT, 'roundtrip-result.json'), JSON.stringify(report, null, 2))
  console.log('PASS M6-08 roundtrip', JSON.stringify(report))
  assert.deepEqual(report.differenceFields, [])
  assert.deepEqual(report.semanticDifferences, [], '存在研究语义差异: ' + JSON.stringify(report.semanticDifferences).slice(0,1500))
  assert.deepEqual(report.sourceCounts, report.importedCounts)
})
