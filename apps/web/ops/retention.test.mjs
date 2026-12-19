import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, writeFileSync, openSync, ftruncateSync, closeSync,
  utimesSync, existsSync, unlinkSync, rmSync, symlinkSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { planRetention, pruneRetention } from './retention.mjs'

const day=86400000
const base=n=>'base-00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const point=n=>'las_'+String(n).padStart(32,'0')
const wal=n=>'0000000100000000'+n.toString(16).toUpperCase().padStart(8,'0')

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'las-retention-test-')), now=Date.now()-1000
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  mkdirSync(join(dir,'wal'))
  const manifests=new Map()
  for(const n of [1,2,3,4]) {
    mkdirSync(join(dir,base(n)))
    const data=Buffer.from('manifest '+n)
    writeFileSync(join(dir,base(n),'backup_manifest'),data)
    manifests.set(n,createHash('sha256').update(data).digest('hex'))
    utimesSync(join(dir,base(n)),new Date(now-5*day),new Date(now-5*day))
  }
  for(let n=1;n<=8;n++) {
    const path=join(dir,'wal',wal(n)), fd=openSync(path,'wx')
    ftruncateSync(fd,16777216)
    closeSync(fd)
    utimesSync(path,new Date(now-5*day),new Date(now-5*day))
  }
  const add=(n,b,age,first,last)=>{
    const data={name:point(n),base:base(b),cluster:'1234',created:now-6*day,at:now-age,
      manifest:manifests.get(b),end:'0/1000000',wal:{}}
    for(let i=first;i<=last;i++) data.wal[wal(i)]='a'.repeat(64)
    writeFileSync(join(dir,point(n)+'.json'),JSON.stringify(data))
    return data
  }
  add(1,1,5*day,1,2)
  add(2,2,3*day-60000,3,4)
  add(3,2,day,3,5)
  const latest=add(4,3,0,6,7)
  writeFileSync(join(dir,'verified.json'),JSON.stringify(latest))
  mkdirSync(join(dir,base(5)+'.partial'))
  writeFileSync(join(dir,'operator-notes.txt'),'keep')
  return {dir,now,latest,add}
}

test('过期点和无引用旧资源被回收，共享全量、最新点、未来 WAL 及未知文件保留',t=>{
  const {dir}=fixture(t)
  const result=pruneRetention(dir,3)
  assert.deepEqual(result,{days:3,kept:3,expired:1,bases:2,wal:2})
  assert.ok(!existsSync(join(dir,point(1)+'.json')))
  assert.ok(!existsSync(join(dir,base(1))))
  assert.ok(!existsSync(join(dir,base(4))))
  assert.ok(existsSync(join(dir,base(2))))
  for(const n of [3,4,5,6,7,8]) assert.ok(existsSync(join(dir,'wal',wal(n))))
  assert.ok(existsSync(join(dir,base(5)+'.partial')))
  assert.equal(readFileSync(join(dir,'operator-notes.txt'),'utf8'),'keep')
  assert.equal(JSON.parse(readFileSync(join(dir,'verified.json'),'utf8')).name,point(4))
})

test('恰好 72 小时的恢复点仍保留，其依赖的更早全量不会过期',t=>{
  const {dir,now,add}=fixture(t)
  add(2,2,3*day,3,4)
  const plan=planRetention(dir,3,now)
  assert.ok(plan.kept.includes(point(2)+'.json'))
  assert.ok(!plan.bases.includes(base(2)))
})

test('保留链缺少 WAL 时整轮拒绝清理',t=>{
  const {dir}=fixture(t)
  unlinkSync(join(dir,'wal',wal(7)))
  assert.throws(()=>pruneRetention(dir,3))
  assert.ok(existsSync(join(dir,point(1)+'.json')))
  assert.ok(existsSync(join(dir,base(1))))
})

test('过期清单损坏或最新标记不一致时拒绝删除',t=>{
  const {dir,latest}=fixture(t)
  writeFileSync(join(dir,point(1)+'.json'),'{broken')
  assert.throws(()=>pruneRetention(dir,3))
  assert.ok(existsSync(join(dir,base(1))))
  unlinkSync(join(dir,point(1)+'.json'))
  writeFileSync(join(dir,'verified.json'),JSON.stringify({...latest,manifest:'b'.repeat(64)}))
  assert.throws(()=>pruneRetention(dir,3),/最新恢复标记/)
})

test('保留链中的符号链接被拒绝，链接目标不变',t=>{
  const {dir}=fixture(t)
  const outside=join(dir,'operator-notes.txt'), path=join(dir,'wal',wal(7))
  unlinkSync(path)
  symlinkSync(outside,path)
  assert.throws(()=>pruneRetention(dir,3),/路径类型/)
  assert.equal(readFileSync(outside,'utf8'),'keep')
  assert.ok(existsSync(join(dir,point(1)+'.json')))
})

test('即使最新恢复点已超过三天，仍保留其完整依赖',t=>{
  const {dir,now}=fixture(t)
  const plan=planRetention(dir,3,now+7*day)
  assert.deepEqual(plan.kept,[point(4)+'.json'])
  assert.ok(!plan.bases.includes(base(3)))
  assert.ok(!plan.wal.includes(wal(6)) && !plan.wal.includes(wal(7)))
  assert.ok(!plan.wal.includes(wal(8)))
})

test('未来时间、混入其他集群和不连续 WAL 清单均拒绝清理',t=>{
  const {dir,latest}=fixture(t)
  const path=join(dir,point(4)+'.json')
  for(const data of [{...latest,at:Date.now()+day},{...latest,cluster:'5678'},
    {...latest,wal:{[wal(6)]:'a'.repeat(64),[wal(8)]:'a'.repeat(64)}}]) {
    writeFileSync(path,JSON.stringify(data))
    assert.throws(()=>pruneRetention(dir,3))
    assert.ok(existsSync(join(dir,point(1)+'.json')))
  }
})

test('通过发布符号链接调用命令行时实际输出预览，且不删除备份',t=>{
  const {dir}=fixture(t)
  const entry=join(dir,'preview.mjs')
  symlinkSync(fileURLToPath(new URL('./retention.mjs',import.meta.url)),entry)
  const child=spawnSync(process.execPath,[entry,dir,'3'],{encoding:'utf8'})
  assert.equal(child.status,0,child.stderr)
  assert.equal(JSON.parse(child.stdout).days,3)
  assert.ok(existsSync(join(dir,point(1)+'.json')))
})
