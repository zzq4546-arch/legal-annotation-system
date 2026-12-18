import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFileSync } from 'node:fs'
import { backup, read } from './backup.mjs'
import { lab } from './lab.mjs'
await lab(async ({cfg,db})=>{
  const a=await backup(cfg)
  await db.query("SELECT pg_advisory_lock(177251204)")
  try { await assert.rejects(backup(cfg),/已在执行/) }
  finally { await db.query("SELECT pg_advisory_unlock(177251204)") }
  assert.equal(read(join(cfg.dir,'verified.json')).name,a.name)
  const b=await backup(cfg)
  assert.equal(b.base,a.base)
  assert.notEqual(b.name,a.name)
  assert(Object.keys(b.wal).length>Object.keys(a.wal).length)
  // 仅破坏本次演练新建的独立测试日志副本，下一次校验必须拒绝发布。
  const bad=join(cfg.dir,'wal',Object.keys(a.wal)[0])
  writeFileSync(bad,Buffer.alloc(32))
  await assert.rejects(backup(cfg),/日志段不完整/)
  assert.equal(read(join(cfg.dir,'verified.json')).name,b.name)
  console.log('PASS full + WAL + lock + checkpoint',Object.keys(b.wal).length)
})
