// 仅在 backup.mjs 持有备份数据库锁时执行删除。命令行入口只预览。
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync, rmSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

const pointName=/^las_[0-9a-f]{32}$/
const baseName=/^base-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const walName=/^[A-F0-9]{24}$/
const sha=/^[a-f0-9]{64}$/
const segment=16777216

function regular(path,directory=false) {
  const stat=lstatSync(path)
  if(stat.isSymbolicLink() || !(directory?stat.isDirectory():stat.isFile())) throw Error('备份路径类型异常')
  return stat
}

function read(path) {
  regular(path)
  return JSON.parse(readFileSync(path,'utf8'))
}

function validate(point,name,now) {
  if(!point || point.name!==name || !pointName.test(name) || !baseName.test(point.base) ||
     !/^\d+$/.test(point.cluster) || !sha.test(point.manifest) ||
     !Number.isSafeInteger(point.at) || !Number.isSafeInteger(point.created) ||
     point.created<=0 || point.at<point.created || point.at>now ||
     !point.wal || typeof point.wal!=='object' || Array.isArray(point.wal)) throw Error('恢复点清单异常')
  const keys=Object.keys(point.wal).sort()
  if(!keys.length || keys.some(key=>!walName.test(key) || !sha.test(point.wal[key]))) throw Error('WAL 清单异常')
  const first=keys[0], last=keys.at(-1)
  if(keys.some(key=>key.slice(0,8)!==first.slice(0,8))) throw Error('WAL 时间线异常')
  const index=key=>parseInt(key.slice(8,16),16)*256+parseInt(key.slice(16),16)
  if(index(last)-index(first)+1!==keys.length) throw Error('WAL 清单不连续')
  return keys
}

export function planRetention(directory,days,now=Date.now()) {
  if(!Number.isInteger(days) || days<1 || days>365 || !Number.isSafeInteger(now)) throw Error('保留天数异常')
  regular(directory,true)
  const dir=realpathSync(directory), cutoff=now-days*86400000
  const walDir=join(dir,'wal')
  regular(walDir,true)
  const latest=read(join(dir,'verified.json'))
  validate(latest,latest.name,now)
  const names=readdirSync(dir).filter(name=>/^las_[0-9a-f]{32}\.json$/.test(name))
  const points=names.map(name=>{
    const point=read(join(dir,name))
    const keys=validate(point,name.slice(0,-5),now)
    if(point.cluster!==latest.cluster) throw Error('恢复点集群不一致')
    return {name,point,keys}
  })
  const published=points.find(row=>row.point.name===latest.name)
  if(!published || !isDeepStrictEqual(published.point,latest) || points.some(row=>row.point.at>latest.at))
    throw Error('最新恢复标记不一致')
  const kept=points.filter(row=>row.point.at>=cutoff || row.point.name===latest.name)
  const requiredBases=new Map(), requiredWal=new Map()
  for(const row of kept) {
    const old=requiredBases.get(row.point.base)
    if(old && old!==row.point.manifest) throw Error('全量清单指纹冲突')
    requiredBases.set(row.point.base,row.point.manifest)
    for(const key of row.keys) {
      const hash=requiredWal.get(key)
      if(hash && hash!==row.point.wal[key]) throw Error('WAL 指纹冲突')
      requiredWal.set(key,row.point.wal[key])
    }
  }
  // 删除前确认保留链的文件齐全。清单异常或引用缺失时整轮拒绝清理。
  for(const [base,hash] of requiredBases) {
    regular(join(dir,base),true)
    const manifest=join(dir,base,'backup_manifest')
    regular(manifest)
    if(createHash('sha256').update(readFileSync(manifest)).digest('hex')!==hash) throw Error('保留全量清单异常')
  }
  for(const key of requiredWal.keys()) {
    if(regular(join(walDir,key)).size!==segment) throw Error('保留 WAL 缺失或不完整')
  }
  const bases=readdirSync(dir).filter(name=>{
    if(!baseName.test(name) || requiredBases.has(name)) return false
    const stat=regular(join(dir,name),true)
    if(stat.mtimeMs>=cutoff) return false
    // 只回收可识别的已完成全量目录；.partial 和未知文件不触碰。
    regular(join(dir,name,'backup_manifest'))
    return true
  })
  const keys=published.keys, frontier=keys.at(-1), timeline=frontier.slice(0,8)
  const wal=readdirSync(walDir).filter(name=>{
    if(!walName.test(name) || requiredWal.has(name) || name.slice(0,8)!==timeline || name>=frontier) return false
    return regular(join(walDir,name)).mtimeMs<cutoff
  })
  return {directory:dir,days,cutoff:new Date(cutoff).toISOString(),latest:latest.name,
    kept:kept.map(row=>row.name).sort(),
    expired:points.filter(row=>!kept.includes(row)).map(row=>row.name).sort(),bases:bases.sort(),wal:wal.sort()}
}

export function pruneRetention(directory,days) {
  const plan=planRetention(directory,days)
  // 先撤销过期索引，再回收其资源。中途失败最多留下孤立文件，不损坏保留链。
  for(const name of plan.expired) unlinkSync(join(plan.directory,name))
  for(const name of plan.bases) rmSync(join(plan.directory,name),{recursive:true})
  for(const name of plan.wal) unlinkSync(join(plan.directory,'wal',name))
  return {days,kept:plan.kept.length,expired:plan.expired.length,bases:plan.bases.length,wal:plan.wal.length}
}

if(process.argv[1] && realpathSync(resolve(process.argv[1]))===fileURLToPath(import.meta.url)) {
  if(process.argv.length!==4) throw Error('仅预览：node retention.mjs /备份目录 保留天数')
  console.log(JSON.stringify(planRetention(process.argv[2],Number(process.argv[3])),null,2))
}
