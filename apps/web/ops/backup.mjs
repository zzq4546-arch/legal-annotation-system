import { createHash, randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, statSync, writeFileSync, realpathSync } from 'node:fs'
import { resolve, join, isAbsolute, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import { pruneRetention } from './retention.mjs'

export const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const segment = 16777216
export const read = file => JSON.parse(readFileSync(file,'utf8'))
function publish(path,data) {
  const tmp = path+'.'+randomUUID()+'.partial'
  writeFileSync(tmp, JSON.stringify(data,null,2),{flag:'wx',mode:0o600,flush:true})
  renameSync(tmp,path)
}

export function tool(bin,cmd,args,cwd,password) {
  const env = { PATH:process.env.PATH, SystemRoot:process.env.SystemRoot, TEMP:process.env.TEMP }
  if (password) env.PGPASSWORD=password
  execFileSync(join(bin,cmd+(process.platform==='win32'?'.exe':'')),args,
    {cwd,env,stdio:'inherit',windowsHide:true})
}

export function config(env) {
  const url = /^jdbc:postgresql:\/\/127\.0\.0\.1:(\d+)\/(annotation_prod|annotation_rehearsal)$/.exec(env.LAS_JDBC)
  if (!url || !env.LAS_BACKUP_PASSWORD || !isAbsolute(env.LAS_PG_BIN??'') || !isAbsolute(env.LAS_BACKUP_DIR??''))
    throw Error('请检查专用库、备份凭据及两个绝对路径')
  const retentionDays=env.LAS_BACKUP_RETENTION_DAYS===undefined?null:Number(env.LAS_BACKUP_RETENTION_DAYS)
  if(retentionDays!==null && (!Number.isInteger(retentionDays) || retentionDays<1 || retentionDays>365))
    throw Error('请检查备份保留天数')
  return {bin:env.LAS_PG_BIN,dir:realpathSync(env.LAS_BACKUP_DIR),retentionDays,connection:{
    host:'127.0.0.1',port:Number(url[1]),database:url[2],user:'las_backup',
    password:env.LAS_BACKUP_PASSWORD, connectionTimeoutMillis:5000}}
}

// 固定使用 PG17 的 16 MiB WAL 段。只接受同一条时间线，缺段或切换主库须重新做全量。
export function chain(first,last) {
  if (![first,last].every(n=>/^[A-F0-9]{24}$/.test(n)) || first.slice(0,8)!==last.slice(0,8))
    throw Error('日志时间线不一致')
  const index = n=>parseInt(n.slice(8,16),16)*256+parseInt(n.slice(16),16)
  const hex = n=>n.toString(16).toUpperCase().padStart(8,'0')
  const count = index(last)-index(first)+1
  if (count<=0 || count>100000) throw Error('日志段范围异常')
  return Array.from({length:count},(_,i)=>{
    const n=index(first)+i
    return first.slice(0,8)+hex(Math.floor(n/256))+hex(n%256)
  })
}

// Windows 的 PostgreSQL 可能以系统代码页返回 data_directory。只采用在本机实际存在的路径。
export function dataPath(hex) {
  const bytes=Buffer.from(hex,'hex')
  const utf8=bytes.toString()
  if(existsSync(utf8)) return realpathSync(utf8)
  return realpathSync(new TextDecoder('gb18030',{fatal:true}).decode(bytes))
}

async function preflight(db,dir) {
  const {rows:[r]} = await db.query("SELECT current_setting('server_version_num')::int AS v,"+
    "current_setting('archive_mode') AS mode,current_setting('archive_library') AS library,"+
    "current_setting('basic_archive.archive_directory') AS wal,encode(textsend(current_setting('data_directory')),'hex') AS data,"+
    "pg_size_bytes(current_setting('wal_segment_size')) AS size,pg_is_in_recovery() AS standby,"+
    "(SELECT system_identifier::text FROM pg_control_system()) AS cluster,"+
    "EXISTS(SELECT FROM pg_tablespace WHERE spcname NOT IN ('pg_default','pg_global')) AS external")
  if (Math.floor(r.v/10000)!==17 || r.mode!=='on' || r.library!=='basic_archive' || r.standby ||
      Number(r.size)!==segment || r.external) throw Error('请检查 PG17 主库、归档配置和表空间')
  const root=dataPath(r.data)
  const rel=relative(root,dir)
  if ((!rel.startsWith('..') && !isAbsolute(rel)) ||
      relative(realpathSync(resolve(root,r.wal)),realpathSync(join(dir,'wal')))!=='')
    throw Error('备份目录不能在数据目录内，且必须匹配归档目录')
  return r.cluster
}

function full(cfg,cluster) {
  const {dir,bin,connection:c}=cfg
  const base='base-'+randomUUID()
  const tmp=base+'.partial'
  tool(bin,'pg_basebackup',['-h',c.host,'-p',String(c.port),'-U',c.user,'-w','-D',tmp,
    '-Fp','-Xs','-c','fast','--manifest-checksums=SHA256'],dir,c.password)
  tool(bin,'pg_verifybackup',[tmp],dir)
  const file=join(dir,tmp,'backup_manifest')
  const manifest=read(file)
  const range=manifest['WAL-Ranges']
  if (range.length!==1 || /"System-Identifier":\s*(\d+)/.exec(readFileSync(file,'utf8'))?.[1]!==cluster)
    throw Error('全量清单与主库不符')
  const info={base,cluster,created:Date.now(),manifest:digest(file),end:range[0]['End-LSN']}
  renameSync(join(dir,tmp),join(dir,base))
  return info
}

// 归档进程异步复制日志。只有在命名恢复点所在段落盘、连续且校验通过后才发布新标记。
async function checkpoint(db,dir,base) {
  const name='las_'+randomUUID().replaceAll('-','')
  const at=Date.now()
  const {rows:[row]}=await db.query('SELECT pg_walfile_name(pg_create_restore_point($1)) AS last,'+
    'pg_walfile_name($2::pg_lsn) AS first',[name,base.end])
  await db.query('SELECT pg_switch_wal()')
  const path=n=>join(dir,'wal',n)
  for(let n=0;n<120 && !existsSync(path(row.last));n++) await sleep(500)
  const files=chain(row.first,row.last)
  const wal={},modified={}
  for(const file of files) {
    const stats=statSync(path(file))
    if (stats.size!==segment) throw Error('日志段不完整')
    const hash=base.wal?.[file]
    modified[file]=stats.mtimeMs
    wal[file]=hash && base.modified?.[file]===stats.mtimeMs ? hash : digest(path(file))
    if(hash && hash!==wal[file]) throw Error('日志校验失败')
  }
  const point={...base,name,at,wal,modified}
  publish(join(dir,name+'.json'),point)
  publish(join(dir,'verified.json'),point)
  return point
}

export async function backup(cfg,force=false) {
  const db=new pg.Client(cfg.connection)
  await db.connect()
  try {
    const {rows:[lock]}=await db.query('SELECT pg_try_advisory_lock(177251204) AS ok')
    if(!lock.ok) throw Error('备份任务已在执行')
    const cluster=await preflight(db,cfg.dir)
    const marker=join(cfg.dir,'verified.json')
    let base=existsSync(marker)?read(marker):null
    if(base && base.cluster!==cluster) throw Error('备份目录已绑定其他集群')
    if(force || !base || Date.now()-base.created>=86400000) base=full(cfg,cluster)
    if(!/^base-[0-9a-f-]{36}$/.test(base.base) ||
       digest(join(cfg.dir,base.base,'backup_manifest'))!==base.manifest) throw Error('全量清单异常')
    const point=await checkpoint(db,cfg.dir,base)
    if(cfg.retentionDays!=null) console.log('保留策略',JSON.stringify(pruneRetention(cfg.dir,cfg.retentionDays)))
    return point
  } finally { await db.end() }
}

if(resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const mode=process.argv[2]
  if(!['full','once','watch'].includes(mode)) throw Error('使用 full、once 或 watch')
  const cfg=config(process.env)
  do {
    try {
      const point=await backup(cfg,mode==='full')
      console.log(new Date(point.at).toISOString(),point.name,'已校验')
    } catch(e) {
      console.error('备份或保留策略失败，请检查成功标记和日志',e.code??e.message)
      if(mode!=='watch') { process.exitCode=1; break }
    }
    if(mode==='watch') await sleep(300000)
  } while(mode==='watch')
}
