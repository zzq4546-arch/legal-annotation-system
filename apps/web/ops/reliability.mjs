import assert from 'node:assert/strict'
import { request as https, Agent } from 'node:https'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { lab } from './lab.mjs'
import { prepare, service, session, base } from './service.mjs'
import { fixture } from './load-fixture.mjs'

// M6-08：并发保存/首次创建/更新/冲突/幂等回归。只在 lab() 复制出的临时合成库运行，不接触任何现有数据库或账号。
const OUT = process.env.M608_OUT || ''
const MAX = 15000
function stats(rows) {
  const a = [...rows].sort((x, y) => x - y)
  assert(a.length)
  const q = p => a[Math.min(a.length - 1, Math.max(0, Math.ceil(a.length * p) - 1))]
  return { n: a.length, min: +a[0].toFixed(1), p50: +q(.5).toFixed(1), p95: +q(.95).toFixed(1), p99: +q(.99).toFixed(1), max: +a.at(-1).toFixed(1), avg: +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) }
}
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical)
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])]))
  return v
}
function progressOf(s) { return s.path.split('/').at(-2) }
function revision(tag) { const m = /-r(\d+)"$/.exec(tag || ''); return m ? Number(m[1]) : 0 }

function save(agent, s, method, condition, note, round) {
  return new Promise(ok => {
    const payload = Buffer.from(JSON.stringify({ graph: s.graph, layout: { review_note: note } }))
    const t0 = performance.now()
    const rec = { round, session: s.login, method, start: 0, tls: 0, status: 0, error: '', requestId: '', etag: '', timeout: false }
    const req = https(base + s.path, { agent, method, timeout: MAX, headers: {
      Cookie: s.cookie, 'X-CSRF-Token': s.token, 'Content-Type': 'application/json', 'Content-Length': payload.length,
      ...(method === 'POST' ? { 'If-None-Match': '*' } : { 'If-Match': condition }),
    } }, res => {
      // 成功响应只读状态/ETag/request_id，不把大 JSON 响应体复制进单线程事件循环。
      res.resume()
      res.on('end', () => {
        rec.status = res.statusCode
        rec.requestId = String(res.headers['x-request-id'] || '')
        rec.etag = res.headers.etag ? String(res.headers.etag) : ''
        rec.clientMs = +(performance.now() - t0).toFixed(1)
        rec.toResponseMs = +(performance.now() - t0 - (rec.tls || 0)).toFixed(1)
        rec.ok = method === 'POST' ? res.statusCode === 201 && !!rec.etag : res.statusCode === 200 && !!rec.etag && rec.etag !== condition
        rec.expectedConflict = res.statusCode === 412
        ok(rec)
      })
    })
    req.on('socket', socket => {
      rec.start = performance.now() - t0
      if (socket.connecting) socket.once('secureConnect', () => { rec.tls = +(performance.now() - t0 - rec.start).toFixed(1) })
    })
    req.on('timeout', () => { rec.timeout = true; rec.error = 'CLIENT_TIMEOUT'; req.destroy() })
    req.on('error', e => { if (!rec.clientMs) rec.clientMs = +(performance.now() - t0).toFixed(1); rec.error = rec.error || e.code || 'CLIENT_ERROR'; rec.status = rec.status || 0; rec.ok = false; ok(rec) })
    req.end(payload)
  })
}

function getDraft(agent, s) {
  return new Promise((ok, fail) => {
    const req = https(base + s.path, { agent, method: 'GET', timeout: MAX, headers: { Cookie: s.cookie } }, res => {
      let body = ''; res.setEncoding('utf8').on('data', x => body += x).on('end', () => {
        if (res.statusCode !== 200) return fail(Error('GET 草稿失败 ' + res.statusCode + ' ' + s.login))
        try { ok(JSON.parse(body)) } catch (e) { fail(e) }
      })
    })
    req.on('timeout', () => req.destroy(Error('GET 超时'))).on('error', fail).end()
  })
}

function summarize(rows) {
  const first = rows.filter(r => r.ok)
  const by = k => rows.filter(r => r[k]).length
  return {
    requests: rows.length, firstSuccess: first.length,
    firstSuccessMs: stats(first.map(r => r.clientMs)), tlsMs: stats(rows.map(r => r.tls || 0)),
    http500: rows.filter(r => r.status === 500).length,
    otherServerErrors: rows.filter(r => r.status >= 500 && r.status !== 500).length,
    unexpectedErrors: rows.filter(r => !r.ok && !r.expectedConflict).length,
    expectedConflicts: by('expectedConflict'), timeouts: rows.filter(r => r.timeout).length,
    status: Object.fromEntries([...new Set(rows.map(r => r.status))].map(s => [s, rows.filter(r => r.status === s).length])),
    requestIds: rows.map(r => r.requestId).filter(Boolean),
  }
}

await lab(async ctx => {
  await prepare(ctx.db, ctx.accounts)
  const report = { startedAt: new Date().toISOString(), base: 'isolated lab() copy of m5-regression', conc: {}, conflict: {}, verifications: {} }
  await service(ctx, ctx.port, async () => {
    const manager = await session(ctx.accounts, 'manager')
    const reviewer = await session(ctx.accounts, 'reviewer')
    const rows = await fixture(ctx, manager, reviewer)
    assert.equal(rows.length, 50)
    const agent = new Agent({ keepAlive: true, maxSockets: 50, ca: readFileSync(join(ctx.dir, 'tls-' + ctx.port + '.pem')) })
    const readAgent = new Agent({ keepAlive: true, maxSockets: 50, ca: readFileSync(join(ctx.dir, 'tls-' + ctx.port + '.pem')) })
    const allIds = rows.map(progressOf)
    const clearDrafts = async ids => { await ctx.db.query('DELETE FROM drafts WHERE progress_id = ANY($1::uuid[])', [ids]) }
    const verify = async (subset, notes, expectRev) => {
      const got = await ctx.db.query('SELECT progress_id, revision, payload, layout FROM drafts WHERE progress_id = ANY($1::uuid[])', [subset.map(progressOf)])
      assert.equal(got.rowCount, subset.length, '数据库缺草稿')
      const map = new Map(got.rows.map(r => [r.progress_id, r]))
      for (const s of subset) {
        const row = map.get(progressOf(s))
        assert(row, '缺少 ' + s.login)
        assert.equal(Number(row.revision), expectRev, s.login + ' 修订号不符')
        assert.equal(row.layout.review_note, notes)
        assert.deepEqual(canonical(row.payload), canonical(s.graph), s.login + ' 数据库内容不符')
      }
      const pages = await Promise.all(subset.map(s => getDraft(readAgent, s)))
      pages.forEach((p, i) => {
        assert.equal(p.revision, expectRev, subset[i].login + ' 读回修订不符')
        assert.equal(p.layout.review_note, notes, subset[i].login + ' 读回备注不符')
        assert.deepEqual(canonical(p.graph), canonical(subset[i].graph), subset[i].login + ' 读回内容不符')
      })
      return { dbRows: subset.length, apiReads: pages.length }
    }
    const runCreateRound = async (subset, round, label) => {
      await clearDrafts(subset.map(progressOf))
      const note = label + '-r' + round
      const out = await Promise.all(subset.map(s => save(agent, s, 'POST', '', note, round)))
      out.forEach((r, i) => { if (r.ok) subset[i].tag = r.etag; assert.equal(revision(subset[i].tag), 1) })
      await verify(subset, note, 1)
      return out
    }
    const runUpdateRound = async (subset, round, label) => {
      const note = label + '-r' + round
      const out = await Promise.all(subset.map(s => save(agent, s, 'PATCH', s.tag, note, round)))
      out.forEach((r, i) => { if (r.ok) subset[i].tag = r.etag })
      await verify(subset, note, 1 + round)
      return out
    }

    // 1) 同 load.mjs 的热身场景：已有 50 份完整关系草稿，第一个 50 并发波次。
    const cold = await Promise.all(rows.map(s => save(agent, s, 'PATCH', s.tag, '冷启动并发-r1', 1)))
    cold.forEach((r, i) => { if (r.ok) rows[i].tag = r.etag; else assert.fail('历史首批场景失败 '+r.status+' '+r.error+' id='+r.requestId) })
    await verify(rows, '冷启动并发-r1', 2)
    report.conc.coldPatch50 = { rounds: [{ round: 1, ...summarize(cold) }], requests: 50, dataVerified: 50 }

    // 2) 持续更新：50 会话连续 PATCH 10 轮。
    const updateRounds = []
    for (let r = 1; r <= 10; r++) {
      const out = await runUpdateRound(rows, r + 1, '持续更新')
      updateRounds.push({ round: r, ...summarize(out) })
    }
    report.conc.update50 = { rounds: updateRounds, requests: updateRounds.reduce((n, x) => n + x.requests, 0), dataVerified: 500 }

    // 3) 分级首次创建：1/2/5/10/20/30/50，各 3 轮。
    report.conc.tiers = {}
    for (const n of [1, 2, 5, 10, 20, 30, 50]) {
      const rounds = []
      for (let r = 1; r <= 3; r++) {
        const out = await runCreateRound(rows.slice(0, n), r, '分级创建-' + n)
        rounds.push({ round: r, ...summarize(out) })
        // 记录实际成功的首存数据；随后清空该分级草稿，保证下一轮仍是首次创建。
      }
      report.conc.tiers['create' + n] = { rounds, requests: rounds.reduce((x, y) => x + y.requests, 0), dataVerified: n * 3 }
      console.log('tier', n, rounds.map(x => ({ p95: x.firstSuccessMs.p95, 500: x.http500, errors: x.unexpectedErrors })))
    }

    // 4) 目标 50 会话首次创建：10 个相互独立轮次（每轮新建 50 行并核对数据/读回）。
    const ten = []
    for (let r = 1; r <= 10; r++) {
      const out = await runCreateRound(rows, r, '50会话首存')
      ten.push({ round: r, ...summarize(out) })
      console.log('first50', r, 'p95', ten.at(-1).firstSuccessMs.p95, '500', ten.at(-1).http500)
    }
    report.conc.create50x10 = { rounds: ten, requests: 500, dataVerified: 500 }

    // 5) 同一草稿两个窗口：同 ETag 并发 PATCH，一成功一 412；无静默覆盖。
    await clearDrafts([progressOf(rows[0])])
    const created = await save(agent, rows[0], 'POST', '', '冲突准备', 0)
    assert.equal(created.status, 201); rows[0].tag = created.etag
    const sameTag = rows[0].tag
    const two = await Promise.all([save(agent, rows[0], 'PATCH', sameTag, '窗口A', 1), save(agent, rows[0], 'PATCH', sameTag, '窗口B', 1)])
    assert.deepEqual(two.map(x => x.status).sort((a,b)=>a-b), [200, 412])
    const winnerNote = two[0].status === 200 ? '窗口A' : '窗口B'
    rows[0].tag = two.find(x => x.status === 200).etag
    await verify([rows[0]], winnerNote, 2)
    report.conflict.patchSameTag = { statuses: two.map(x => x.status), requestIds: two.map(x => x.requestId), winnerNote, dataVerified: 1 }

    // 6) 同一新草稿两个窗口并发首存：一 201 一 412，仅 1 行，无重复副作用。
    await clearDrafts([progressOf(rows[0])])
    const dup = await Promise.all([save(agent, rows[0], 'POST', '', '重复首存A', 0), save(agent, rows[0], 'POST', '', '重复首存B', 0)])
    assert.deepEqual(dup.map(x => x.status).sort((a,b)=>a-b), [201, 412])
    const winner = dup.find(x => x.status === 201)
    rows[0].tag = winner.etag
    const winner2 = dup[0].status === 201 ? '重复首存A' : '重复首存B'
    await verify([rows[0]], winner2, 1)
    report.conflict.createSameProgress = { statuses: dup.map(x => x.status), requestIds: dup.map(x => x.requestId), winnerNote: winner2, dataVerified: 1 }

    agent.destroy(); readAgent.destroy(); await manager.api.dispose(); await reviewer.api.dispose()
  })
  // 服务停止后解析固定操作日志（不含正文/凭据），按 request_id 核对保存响应。
  const log = readFileSync(join(ctx.dir, 'log-' + ctx.port, 'service.log'), 'utf8')
  const lines = log.split(/\r?\n/)
  const http = new Map(), draft = new Map()
  for (const line of lines) {
    let m = /event=http request_id=(\S+) kind=SAVE status=(\d+) ms=(\d+)/.exec(line)
    if (m) http.set(m[1], { status: +m[2], ms: +m[3] })
    m = /event=draft_save request_id=(\S+) action=(\S+) outcome=(\S+) phase=(\S+) assignment=(\S+) progress=(\S+) revision=(\d+) inside_ms=(\d+)/.exec(line)
    if (m) draft.set(m[1], { action: m[2], outcome: m[3], phase: m[4], revision: +m[6], insideMs: +m[7] })
  }
  const ids = []
  const walk = value => { if (!value || typeof value !== 'object') return; if (Array.isArray(value.requestIds)) ids.push(...value.requestIds); for (const v of Object.values(value)) if (v && typeof v === 'object') walk(v) }
  walk(report.conc); walk(report.conflict)
  report.server = {
    saveLogEntries: http.size, draftLogEntries: draft.size,
    serverMs: stats([...http.values()].map(x => x.ms)),
    server500: [...http.values()].filter(x => x.status === 500).length,
    failureCategories: lines.filter(l => l.includes('event=request_failure')).map(l => /cause=(\S+)/.exec(l)?.[1] || 'UNKNOWN'),
    draftOutcomes: Object.fromEntries([...new Set([...draft.values()].map(x => x.outcome))].map(k => [k, [...draft.values()].filter(x => x.outcome === k).length])),
    requestIdLinkedEntries: ids.filter(id => http.has(id)).length,
    draftLinkedEntries: ids.filter(id => draft.has(id)).length,
    totalSaveRequests: ids.length,
  }
  assert.equal(report.server.requestIdLinkedEntries, ids.length, '存在未关联服务端请求日志的保存')
  assert.equal(report.server.draftLinkedEntries, ids.length, '存在未关联 draft_save 日志的保存')
  report.finishedAt = new Date().toISOString()
  if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
})
