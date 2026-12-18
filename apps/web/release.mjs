// 在单独的发布目录中运行。仅向需要相应权限的子进程传递凭据。
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, closeSync, openSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { get } from 'node:https'
import { setTimeout as sleep } from 'node:timers/promises'

const web = fileURLToPath(new URL('.', import.meta.url))
const api = resolve(web, '../api')
const jar = ['-jar', 'target/api-0.0.1-SNAPSHOT.jar']
const windows = process.platform === 'win32'
const base = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  /^(PATH|PATHEXT|SYSTEMROOT|COMSPEC|TEMP|TMP|USERPROFILE|HOME|JAVA_HOME|LANG|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\))$/i.test(k)))

export function run(cmd, args, env = base, cwd = api) {
  const r = spawnSync(cmd, args, { cwd, env, windowsHide:true, stdio:'inherit' })
  if (r.status !== 0) throw Error(cmd + ' 执行失败')
}

function build() {
  // Windows 批处理只使用固定命令，不拼接环境变量。
  if (windows) {
    run('cmd.exe',['/d','/c','npm.cmd ci --prefer-offline --no-audit && npm.cmd run build'],base,web)
    run('cmd.exe',['/d','/c','mvnw.cmd -B -ntp -DskipTests package'])
  } else {
    run('npm',['ci','--prefer-offline','--no-audit'],base,web)
    run('npm',['run','build'],base,web)
    run('./mvnw',['-B','-ntp','-DskipTests','package'])
  }
}

function required(cfg, key) {
  if (!cfg[key]?.trim()) throw Error('缺少 ' + key)
  return cfg[key]
}

export function migrate(cfg) {
  run('java',[...jar,'migrate'],{...base, LAS_JDBC:required(cfg,'LAS_JDBC'),
    LAS_OWNER_PASSWORD:required(cfg,'LAS_OWNER_PASSWORD')})
}

export function settings(cfg) {
  const env = {...base, LAS_BIND:cfg.LAS_BIND || '127.0.0.1', LAS_PORT:cfg.LAS_PORT || '8443'}
  for (const name of ['LAS_JDBC','LAS_APP_PASSWORD','LAS_TLS_PASSWORD','LAS_KEYSTORE'])
    env[name] = required(cfg,name)
  if (!/^jdbc:postgresql:\/\/127\.0\.0\.1:\d{1,5}\/annotation_(prod|rehearsal)$/.test(env.LAS_JDBC)
      || !/^\d{1,5}$/.test(env.LAS_PORT) || +env.LAS_PORT < 1 || +env.LAS_PORT > 65535
      || cfg.LAS_OWNER_PASSWORD === env.LAS_APP_PASSWORD || !existsSync(env.LAS_KEYSTORE))
    throw Error('请核对独立数据库、不同的数据库密码、证书文件和端口')
  env.LAS_KEYSTORE = pathToFileURL(resolve(env.LAS_KEYSTORE)).href
  for (const key of ['LAS_LOG_DIR','LAS_BACKUP_MARKER']) {
    if (cfg[key]) env[key] = resolve(cfg[key])
  }
  return env
}

export function serve(env, stdio='inherit') {
  // 日志目录不可写时不带病启动，避免故障期间失去记录。
  const logs = env.LAS_LOG_DIR || resolve(api,'../../.local/operations')
  mkdirSync(logs,{recursive:true,mode:0o700})
  closeSync(openSync(resolve(logs,'service.log'),'a',0o600))
  return spawn('java',[...jar,'--spring.profiles.active=prod','--spring.config.location=classpath:/'],
    {cwd:api,env,stdio,windowsHide:true})
}

export function request(port,path,ca) {
  return new Promise((ok,fail) => {
    get({hostname:'127.0.0.1',port,path,ca,timeout:4000}, res => {
      let data = ''
      res.setEncoding('utf8').on('data',s=>data+=s).on('end',()=>ok({status:res.statusCode,headers:res.headers,data}))
    }).on('timeout',function(){this.destroy(Error('timeout'))}).on('error',fail)
  })
}

export async function waitReady(child,port,ca) {
  for (let i=0;i<60;i++) {
    if (child.exitCode !== null) throw Error('API 启动失败')
    const res = await request(port,'/actuator/health/readiness',ca).catch(()=>null)
    if (res?.status===200 && JSON.parse(res.data).status==='UP') return
    await sleep(500)
  }
  throw Error('数据库或 HTTPS 服务未就绪')
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mode = process.argv[2] ?? 'deploy'
  if (!['deploy','serve','build','migrate'].includes(mode)) throw Error('未知发布命令')
  const cfg = process.env
  const env = ['deploy','serve'].includes(mode) ? settings(cfg) : null
  if (mode==='deploy') required(cfg,'LAS_OWNER_PASSWORD')
  if (mode==='deploy' || mode==='build') build()
  if (mode==='deploy' || mode==='migrate') migrate(cfg)
  if (env) {
    const child = serve(env)
    child.on('exit',code=>{
      process.exitCode=code ?? 1
      if (code) console.error('服务异常退出，请核对端口、证书、运行凭据和迁移状态。')
    })
    for (const sig of ['SIGINT','SIGTERM']) process.on(sig,()=>child.kill())
  }
}
