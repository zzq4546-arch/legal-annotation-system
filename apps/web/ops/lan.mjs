// 局域网演练入口。默认只列候选网卡，显式 serve 才会启动应用。
import { networkInterfaces } from 'node:os'
import { isIPv4 } from 'node:net'
import { createServer, get } from 'node:https'
import { checkServerIdentity } from 'node:tls'
import { once } from 'node:events'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve, settings } from '../release.mjs'

export function privateIP(ip) {
  return isIPv4(ip) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(ip)
}

function candidates() {
  return Object.values(networkInterfaces()).flat().filter(i => !i.internal && privateIP(i.address)).map(i => i.address)
}

export function endpoint(ip, port = '8443') {
  if (!privateIP(ip) || !/^[1-9]\d{3,4}$/.test(port) || +port < 1024 || +port > 65535 ||
      [15807, 55807, 5432].includes(+port)) throw Error('需要单个局域网 IPv4 和独立 HTTPS 端口')
  return { host: ip, port: Number(port) }
}

// 预检时连接回环地址，但用实际访问 IP 校验证书 SAN。任何模式均要求可信链。
function read(target, path, ca, localPort) {
  return new Promise((ok, fail) => {
    const req = get({ ...target, path, ca, agent: false, rejectUnauthorized: true,
      ...(localPort && { host: '127.0.0.1', port: localPort,
        checkServerIdentity: (_, cert) => checkServerIdentity(target.host, cert) }),
    }, res => {
      let body = ''
      res.setEncoding('utf8').on('data', chunk => {
        body += chunk
        if (body.length > 4 * 1024 * 1024) req.destroy(Error('检查响应过大'))
      })
      res.on('error', fail).on('end', () => res.statusCode === 200 ? ok(body) : fail(Error(path + ' HTTP ' + res.statusCode)))
    })
    req.on('error', fail)
    req.setTimeout(5000, () => req.destroy(Error('HTTPS 超时')))
  })
}

export async function probe(target, ca) {
  const json = async path => JSON.parse(await read(target, path, ca))
  if ((await json('/actuator/health/readiness')).status !== 'UP') throw Error('服务尚未就绪')
  if (typeof (await json('/api/v1/public/config')).invitation_enabled !== 'boolean') throw Error('公开配置版本不匹配')
  if (!(await json('/api/v1/auth/csrf')).token) throw Error('会话初始化失败')
  const html = await read(target, '/', ca)
  if (!html.includes('id="root"')) throw Error('缺少前端入口')
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[\w.-]+\.(?:js|css))"/g)].map(m => m[1])
  for (const ext of ['.js', '.css']) {
    const path = assets.find(name => name.endsWith(ext))
    if (!path) throw Error('首页缺少 ' + ext)
    const body = await read(target, path, ca)
    if (!body.trim() || body.trimStart().startsWith('<')) throw Error('静态资源不可用 ' + path)
  }
}

export async function checkCertificate(target, ca, pfx, passphrase) {
  const server = createServer({ pfx, passphrase }, (_, res) => res.end('ok'))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await read(target, '/', ca, server.address().port)
  } finally { server.close() }
}

async function main([mode = 'plan', ip, port], cfg) {
  if (mode === 'plan') {
    console.log('本机候选地址（仅列举，未开放端口）', candidates())
    return
  }
  const target = endpoint(ip, port)
  const ca = cfg.LAS_CA ? readFileSync(cfg.LAS_CA) : undefined
  if (mode === 'probe') {
    await probe(target, ca)
    console.log('PASS HTTPS、就绪、公开配置、会话和前端入口')
    return
  }
  if (!['check','serve'].includes(mode) || !candidates().includes(ip)) throw Error('请指定本机网卡上的私网地址')
  if (!cfg.LAS_JDBC?.endsWith('/annotation_rehearsal')) throw Error('仅允许演练库')
  if (cfg.LAS_OWNER_PASSWORD) throw Error('请先从运行环境移除迁移密码')
  const env = settings({...cfg, LAS_BIND: ip, LAS_PORT: String(target.port)})
  for (const file of ['../../api/target/api-0.0.1-SNAPSHOT.jar','../dist/index.html']) {
    if (!existsSync(resolve(import.meta.dirname, file))) throw Error('请先在独立发布目录构建 ' + file)
  }
  await checkCertificate(target, ca, readFileSync(cfg.LAS_KEYSTORE), cfg.LAS_TLS_PASSWORD)
  console.log('证书与构建文件检查通过。目标地址 https://' + ip + ':' + target.port)
  if (mode === 'check') return
  const child = serve(env)
  for (const sig of ['SIGINT','SIGTERM']) process.once(sig, () => child.kill())
  child.on('exit', code => { process.exitCode = code ?? 1 })
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2), process.env).catch(err => { console.error(err.message); process.exitCode = 1 })
}
