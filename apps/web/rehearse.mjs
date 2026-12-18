// 独立目录及固定端口，绝不接受外部传来的目标库。证书只用于本次回环测试。
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { chromium } from 'playwright-core'
import { checkAccounts } from './account-check.mjs'
import { run, migrate, settings, serve, request, waitReady } from './release.mjs'

process.chdir(import.meta.dirname)
process.argv.push('--m5-rehearsal')
const dir = resolve('../../.local/m5-rehearsal')
// Windows 异常退出会留下 pid 文件。只在进程确实存在时阻止启动，遗留文件由 PostgreSQL 自行校验。
const pidFile = dir+'/postgres/postmaster.pid'
if (existsSync(pidFile)) {
  try {
    process.kill(Number(readFileSync(pidFile,'utf8').split('\n')[0]),0)
    throw Error('演练库已启动，请先检查运行中的演练')
  } catch (e) { if (e.code!=='ESRCH') throw e }
}
const { db } = await import('./dev-db.mjs')
let child, browser
let stoppedDb = false
async function stopDb() {
  if (process.platform==='win32') {
    // embedded-postgres 在 Windows 默认强制结束进程，改用随包的 pg_ctl 正常关库。
    const {pg_ctl} = await import('@embedded-postgres/windows-x64')
    run(pg_ctl,['-D',dir+'/postgres','stop','-m','fast'])
    db.process = undefined
  } else await db.stop()
  stoppedDb = true
}
try {
  const { owner, app } = JSON.parse(readFileSync(dir+'/credentials.json','utf8'))
  const password = randomBytes(24).toString('hex')
  const key = dir+'/'+randomBytes(8).toString('hex')
  const cfg = { LAS_JDBC:'jdbc:postgresql://127.0.0.1:56593/annotation_rehearsal',
    LAS_OWNER_PASSWORD:owner, LAS_APP_PASSWORD:app, LAS_TLS_PASSWORD:password,
    LAS_KEYSTORE:key+'.p12', LAS_PORT:'18493', LAS_LOG_DIR:key+'-logs' }
  const cert = ['-keystore',cfg.LAS_KEYSTORE,'-storetype','PKCS12','-storepass:env','LAS_TEST_KEY']
  const ke = {PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,LAS_TEST_KEY:password}
  run('keytool',['-genkeypair','-keyalg','RSA','-validity','1','-dname','CN=localhost',
    '-ext','SAN=ip:127.0.0.1',...cert],ke)
  run('keytool',['-exportcert','-rfc','-file',key+'.pem',...cert],ke)
  const ca = readFileSync(key+'.pem')
  assert.throws(()=>settings({...cfg,LAS_JDBC:'jdbc:postgresql://127.0.0.1:55432/annotation'}))
  assert.throws(()=>settings({...cfg,LAS_TLS_PASSWORD:''}))
  const env = settings(cfg)
  assert(!('LAS_OWNER_PASSWORD' in env))
  migrate(cfg)
  migrate(cfg)
  if (process.argv.includes('--verify')) {
    const args = ['-B','-ntp','-Dspring.profiles.active=isolated',
      '-Dspring.config.additional-location=file:../../.local/m5-rehearsal/db.properties','verify']
    if (process.platform==='win32') run('cmd.exe',['/d','/c','mvnw.cmd',...args])
    else run('./mvnw',args)
  }
  child = serve(env)
  await waitReady(child,env.LAS_PORT,ca)
  const get = path=>request(env.LAS_PORT,path,ca)
  const res = await get('/api/v1/auth/csrf')
  assert.equal(res.status,200)
  const cookie = res.headers['set-cookie'][0]
  for (const part of ['__Host-LAS=','Secure','HttpOnly','SameSite=Lax','Path=/']) assert(cookie.includes(part))
  assert.equal((await get('/api/v1/me')).status,401)
  assert.equal((await get('/actuator/env')).status,401)
  browser = await chromium.launch({channel:'chrome',chromiumSandbox:true})
  const page = await browser.newPage({ignoreHTTPSErrors:true})
  const ready = page.waitForResponse('**/actuator/health/readiness')
  await page.goto('https://127.0.0.1:'+env.LAS_PORT)
  await page.getByLabel('账号').waitFor({timeout:6000})
  assert.equal((await ready).status(),200)
  console.log('PASS HTTPS / Chrome / Cookie / permission / migration')
  await checkAccounts(cfg,browser,page,db)
  const response = await get('/api/v1/me?private=never-record-this')
  const requestId = JSON.parse(response.data).request_id
  assert.equal(response.headers['x-request-id'],requestId)
  assert.deepEqual(JSON.parse((await get('/health/ready')).data),{status:'UP'})
  const logs = readFileSync(cfg.LAS_LOG_DIR+'/service.log','utf8')
  assert(logs.includes('request_id='+requestId+' kind=API status=401'))
  assert(logs.includes('event=monitor') && logs.includes('backup=UNCONFIGURED'))
  assert(!/never-record-this|lead_|member_|__Host-LAS|password|[0-9a-f]{64}/i.test(logs))
  await stopDb()
  assert.equal((await get('/health/live')).status,200)
  assert.equal((await get('/health/ready')).status,503)
  await page.evaluate(()=>window.dispatchEvent(new Event('online')))
  await page.getByText(/服务暂不可用/).waitFor({timeout:8000})
  console.log('PASS request correlation / privacy / monitoring / database outage / visible warning')
} finally {
  await browser?.close()
  if (child && child.exitCode===null) {
    const stopped = once(child,'exit')
    child.kill()
    await stopped
  }
  if (!stoppedDb) await stopDb()
}
