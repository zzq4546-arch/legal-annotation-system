// 只使用 verify.ps1 已关闭的合成试验库。每次新建目录，绝不对原目录启动、迁移或写入。
import { existsSync, cpSync, readFileSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { tool, read, config, dataPath } from './backup.mjs'

export const root=resolve(import.meta.dirname,'../../..')
export const bin=process.env.LAS_PG_BIN || join(root,'.local/m5-native/pgsql/bin')
export const local=join(root,'.local/m5-regression/.local')
export function start(dir,folder,port,archive=false) {
  const args='-h 127.0.0.1 -p '+port+(archive
    ? ' -c archive_mode=on -c archive_library=basic_archive -c basic_archive.archive_directory=../vault/wal'
    : ' -c archive_mode=off')
  tool(bin,'pg_ctl',['-D',folder,'-o',args,'-l',folder+'.log','-w','start'],dir)
}
export function stop(dir,folder) {
  tool(bin,'pg_ctl',['-D',folder,'stop','-m','fast','-w'],dir)
}

export async function connect(port,password,database='annotation_rehearsal') {
  const c=new pg.Client({user:'postgres',password,database,host:'127.0.0.1',port,connectionTimeoutMillis:4000})
  await c.connect()
  return c
}
export async function lab(task) {
  const seed=join(local,'postgres')
  // 隔离 worktree 用 junction 链接主工作区的只读种子时，realpath 会指向主工作区。
  // 只读取链接目标准备副本（不写入种子），随后仍复制到本 worktree 的 m5-run-* 再启动。
  const realSeed=existsSync(seed)?realpathSync(seed):seed
  if(!existsSync(join(local,'export.example.json')) || existsSync(join(realSeed,'postmaster.pid')) ||
    !existsSync(join(bin,'pg_basebackup.exe')) || !existsSync(realSeed))
    throw Error('需要已停止的 m5-regression 合成数据库、导出样例及完整 PG17 工具')
  const dir=mkdtempSync(join(root,'.local/m5-run-'))
  const secrets=read(join(local,'credentials.json'))
  const accounts=Object.fromEntries(readFileSync(join(local,'accounts.properties'),'utf8')
    .split(/\r?\n/).filter(s=>s.includes('=')).map(s=>s.split('=')))
  const port=56595
  const vault=join(dir,'vault')
  mkdirSync(join(vault,'wal'),{recursive:true})
  cpSync(realSeed,join(dir,'primary'),{recursive:true,errorOnExist:true,force:false})
  const pass=randomBytes(24).toString('hex')
  const cfg=config({LAS_JDBC:'jdbc:postgresql://127.0.0.1:'+port+'/annotation_rehearsal',
      LAS_BACKUP_DIR:vault,LAS_BACKUP_PASSWORD:pass,LAS_PG_BIN:bin})
  start(dir,'primary',port,true)
  let db
  try {
    const init=await connect(port,secrets.admin,'postgres')
    try {
      const {rows:[row]}=await init.query("SELECT encode(textsend(current_setting('data_directory')),'hex') AS data")
      if(dataPath(row.data)!==join(dir,'primary')) throw Error('演练目录不符')
      await init.query('ALTER DATABASE annotation RENAME TO annotation_rehearsal')
      await init.query("CREATE ROLE las_backup LOGIN REPLICATION PASSWORD '"+pass+"'")
    } finally { await init.end() }
    db=await connect(port,secrets.admin)
    await db.query('GRANT pg_read_all_settings TO las_backup; GRANT EXECUTE ON FUNCTION '+
      'pg_control_system(),pg_create_restore_point(text),pg_switch_wal() TO las_backup')
    await task({cfg,db,dir,secrets,accounts,port})
  } finally {
    await db?.end()
    if(existsSync(join(dir,'primary/postmaster.pid'))) stop(dir,'primary')
  }
}
