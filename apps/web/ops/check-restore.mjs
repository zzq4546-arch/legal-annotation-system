import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { backup } from './backup.mjs'
import { restore } from './restore.mjs'
import { lab, start, stop, connect, bin } from './lab.mjs'
import { service, session, until, base, prepare, upload } from './service.mjs'

const hash=data=>createHash('sha256').update(data).digest('hex')
async function snapshot(db) {
  const {rows:tables}=await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY 1")
  const counts={}
  for(const {tablename:t} of tables) {
    assert.match(t,/^[a-z_]+$/)
    counts[t]=Number((await db.query('SELECT count(*) AS n FROM '+t)).rows[0].n)
  }
  const {rows:files}=await db.query(`SELECT original_sha256 AS digest,sha256(original_bytes) AS actual FROM document_versions
    UNION ALL SELECT digest,sha256(content) FROM import_objects
    UNION ALL SELECT digest,sha256(content) FROM archive_jobs WHERE state='READY'
    UNION ALL SELECT source_sha256,sha256(source_bytes) FROM guide_versions WHERE source_bytes IS NOT NULL
    ORDER BY 1`)
  for(const f of files) assert(f.digest.equals(f.actual))
  const {rows:results}=await db.query('SELECT id,work_item_id,review_id,graph,layout,source_map FROM final_results ORDER BY id')
  assert(results.length>0 && files.length>0)
  return {counts,files:files.length,results:results.length,fileHash:hash(JSON.stringify(files)),graphHash:hash(JSON.stringify(results))}
}
await lab(async ctx=>{
  const {cfg,db,dir,accounts,secrets,port}=ctx
  const payload=await prepare(db,accounts)
  const path='/results/'+payload.result_ids[0]+'/export'
  const initial=await backup(cfg)
  let original,job,batch,old
  const key=crypto.randomUUID()
  await service(ctx,port,async()=>{
    const manager=await session(accounts,'manager')
    old=manager.api
    original=await manager.get(path)
    batch=await upload(manager)
    job=await manager.write('/exports',payload,202,key)
    // 看到真实领取事务提交后立即中断进程，留下已落库的租约和原件。
    await until(async()=> (await db.query("SELECT state FROM archive_jobs WHERE id=$1",[job.id])).rows[0].state==='RUNNING',10000,10)
  })
  assert.equal((await db.query('SELECT state FROM archive_jobs WHERE id=$1',[job.id])).rows[0].state,'RUNNING')
  const before=await snapshot(db)
  const point=await backup(cfg)
  assert.equal(point.base,initial.base)
  // 这个变更晚于恢复点，恢复后必须消失。
  await db.query("INSERT INTO projects(name) VALUES ('隔离恢复点之后')")
  await db.end()
  stop(dir,'primary')
  const started=Date.now()
  const target=join(dir,'recovered')
  restore(bin,cfg.dir,point.name,target)
  assert.throws(()=>restore(bin,cfg.dir,point.name,target),{code:'EEXIST'})
  start(dir,'recovered',56596)
  const restored=await connect(56596,secrets.admin)
  try {
    // pg_ctl 在热备可读时就可能返回，等到达命名恢复点并切换到读写后再核对。
    await until(async()=>!(await restored.query('SELECT pg_is_in_recovery() AS state')).rows[0].state)
    assert.deepEqual(await snapshot(restored),before)
    // 在副本让已中断任务立即到期，避免等待三分钟。仍由真实调度器登记失败。
    await restored.query("UPDATE archive_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[job.id])
    await service(ctx,56596,async()=>{
      assert.equal((await old.get(base+'/api/v1/me')).status(),401)
      await old.dispose()
      const manager=await session(accounts,'manager')
      const getJob=id=>manager.get('/jobs/'+id)
      await until(async()=> (await getJob(job.id)).state==='FAILED')
      assert((await getJob(job.id)).failure)
      assert.equal((await manager.write('/exports',payload,202,key)).id,job.id)
      await until(async()=> (await manager.get('/imports/'+batch.batch_id))[0].state==='READY')
      const retry=crypto.randomUUID()
      const [a,b]=await Promise.all([1,2].map(()=>manager.write('/exports',payload,202,retry)))
      assert.equal(a.id,b.id)
      const done=await until(async()=>{
        const j=await getJob(a.id)
        assert.notEqual(j.state,'FAILED')
        return j.state==='READY' && j
      })
      const res=await manager.api.get(base+'/api/v1/projects/'+accounts.project+'/exports/'+done.id+'/download')
      assert.equal(res.status(),200)
      assert.equal(hash(await res.body()),done.sha256)
      const after=await manager.get(path)
      assert.deepEqual(after,original)
      const {rows:[row]}=await restored.query("SELECT count(*) AS n FROM archive_jobs WHERE state='READY' AND id IN ($1,$2)",[job.id,a.id])
      assert.equal(+row.n,1)
      await manager.api.dispose()
    })
    const summary={tables:Object.keys(before.counts).length,rows:Object.values(before.counts).reduce((a,b)=>a+b),
      files:before.files,results:before.results,restoreSeconds:(Date.now()-started)/1000,
      pointAgeSeconds:(started-point.at)/1000,failed:1,published:1}
    writeFileSync(join(dir,'restore.json'),JSON.stringify(summary,null,2))
    console.log('PASS T12',JSON.stringify(summary))
  } finally { await restored.end(); stop(dir,'recovered') }
})
