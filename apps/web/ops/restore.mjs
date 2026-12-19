import { join, resolve, basename, dirname, relative, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cpSync, copyFileSync, chmodSync, appendFileSync, writeFileSync, realpathSync, lstatSync } from 'node:fs'
import { chain, digest, read, tool } from './backup.mjs'

// 仅恢复本单位可信介质。恢复目录必须全新，禁止就地替换或自动接入原流量。
export function restore(bin,vault,point,target) {
  if(!/^las_[0-9a-f]{32}$/.test(point)) throw Error('恢复点名称无效')
  const dir=realpathSync(vault)
  const dst=join(realpathSync(dirname(target)),basename(target))
  const location=relative(dir,dst)
  if(!isAbsolute(location) && !/^\.\.[\\/]/.test(location)) throw Error('目标必须位于备份目录外')
  const p=read(join(dir,point+'.json'))
  if(p.name!==point || !/^base-[a-f0-9-]{36}$/.test(p.base)) throw Error('清单无效')
  const base=join(dir,p.base)
  if(lstatSync(base).isSymbolicLink() || digest(join(base,'backup_manifest'))!==p.manifest)
    throw Error('全量清单不一致')
  const keys=Object.keys(p.wal)
  if(!keys.length || chain(keys[0],keys.at(-1)).length!==keys.length) throw Error('归档段不连续')
  // cpSync 自行创建全新目标；预建目录会与 errorOnExist 在 Node 24 下冲突。
  cpSync(base,dst,{recursive:true,force:false,errorOnExist:true,filter:src=>{
    if(lstatSync(src).isSymbolicLink()) throw Error('拒绝外部链接')
    return true
  }})
  chmodSync(dst,0o700)
  tool(bin,'pg_verifybackup',[basename(dst)],dirname(dst))
  // 在隔离目录中补齐全量之后的日志。没有网络恢复或回退到其他主库的路径。
  for(const key of chain(keys[0],keys.at(-1))) {
    const file=join(dst,'pg_wal',key)
    copyFileSync(join(dir,'wal',key),file)
    if(digest(file)!==p.wal[key]) throw Error('归档日志校验失败')
  }
  appendFileSync(join(dst,'postgresql.auto.conf'),[
    '',"listen_addresses = '127.0.0.1'","archive_mode = 'off'","restore_command = 'exit 1'",
    "primary_conninfo = ''","recovery_target_timeline = 'current'",
    "recovery_target_name = '"+point+"'","recovery_target_action = 'promote'",''
  ].join('\n'))
  writeFileSync(join(dst,'recovery.signal'),'',{flag:'wx'})
  return p.at
}

if(resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [point,target]=process.argv.slice(2)
  if(!isAbsolute(target??'')) throw Error('需指定新的绝对路径')
  restore(process.env.LAS_PG_BIN,process.env.LAS_BACKUP_DIR,point,target)
  console.log('已准备隔离恢复目录，请用独立端口启动并核对恢复点和定稿。')
}
