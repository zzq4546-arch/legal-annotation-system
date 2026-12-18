import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { request } from 'playwright-core'
import { migrate, run, settings, serve, waitReady } from '../release.mjs'
import { client } from '../workflow-api.mjs'

export const base='https://127.0.0.1:18495'
export async function until(fn,timeout=60000,delay=200) {
  const start=Date.now()
  do {
    const result=await fn()
    if(result) return result
    await sleep(delay)
  } while(Date.now()-start<timeout)
  throw Error('等待后台任务超时')
}

export async function session(accounts,login) {
  const api=await request.newContext({ignoreHTTPSErrors:true})
  const path=base+'/api/v1/auth/'
  const {token}=await (await api.get(path+'csrf')).json()
  const res=await api.post(path+'login',{headers:{'X-CSRF-Token':token},data:{login,password:accounts[login]}})
  if(res.status()!==204) throw Error('演练登录失败 '+res.status())
  return {...client(base,accounts.project,{request:api}),api}
}

export async function service({secrets,dir},port,task) {
  // M6-09D：M6-08 时代脚本以 V23 种子副本启动服务；启动前统一走正式 Flyway 迁移链升到当前版本（幂等）。
  // 这样旧可靠性脚本、恢复检查与往返检查无需再手工维护迁移版本，也不伪造 flyway_schema_history。
  migrate({ LAS_JDBC: 'jdbc:postgresql://127.0.0.1:' + port + '/annotation_rehearsal', LAS_OWNER_PASSWORD: secrets.owner })
  const key=join(dir,'tls-'+port)
  const pass=randomBytes(24).toString('hex')
  const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,LAS_TEST_KEY:pass}
  const cert=['-keystore',key+'.p12','-storetype','PKCS12','-storepass:env','LAS_TEST_KEY']
  run('keytool',['-genkeypair','-keyalg','RSA','-validity','1','-dname','CN=localhost',
    '-ext','SAN=ip:127.0.0.1',...cert],env)
  run('keytool',['-exportcert','-rfc','-file',key+'.pem',...cert],env)
  const child=serve(settings({LAS_JDBC:'jdbc:postgresql://127.0.0.1:'+port+'/annotation_rehearsal',
    LAS_APP_PASSWORD:secrets.app,LAS_TLS_PASSWORD:pass,LAS_KEYSTORE:key+'.p12',LAS_PORT:'18495',
    LAS_LOG_DIR:join(dir,'log-'+port),LAS_BACKUP_MARKER:join(dir,'vault/verified.json')}))
  try {
    await waitReady(child,18495,readFileSync(key+'.pem'))
    return await task()
  } finally {
    if(child.exitCode===null && child.signalCode===null){
      const stopped=once(child,'exit')
      child.kill()
      await stopped
    }
  }
}

// 测试副本的脚本在 M4 回归末尾撤过权限。只给合成账号恢复本次演练需要的能力。
export async function prepare(db,accounts) {
  await db.query(`UPDATE project_members SET active=true,can_manage=(user_id=$2),
    can_export=(user_id=$2),can_review=(user_id=$3),can_annotate=(user_id=$4 OR user_id=$5)
    WHERE project_id=$1 AND user_id IN ($2,$3,$4,$5)`,
    [accounts.project,...['manager','reviewer','annotator_a','annotator_b'].map(u=>accounts[u+'.id'])])
  const {rows:[result]}=await db.query(`SELECT f.id FROM final_results f WHERE project_id=$1
    AND jsonb_array_length(graph->'relations')>0 ORDER BY signed_at LIMIT 1`,[accounts.project])
  if(!result) throw Error('缺少合成定稿')
  return {mode:'RESEARCH',prefix:'验收',result_ids:[result.id]}
}

export async function upload(manager) {
  const files={name:'演练.txt',mimeType:'text/plain',buffer:Buffer.from('本院认为，甲已交货。'+crypto.randomUUID())}
  return manager.write('/imports',{name:'批量解析演练',files},202,crypto.randomUUID())
}
