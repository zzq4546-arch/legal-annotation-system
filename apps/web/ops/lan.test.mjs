import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { networkInterfaces } from 'node:os'
import { endpoint, privateIP, checkCertificate } from './lan.mjs'

test('只接受精确私网 IPv4，拒绝通配、公网、回环和试点端口', () => {
  for (const ip of ['10.1.2.3','172.16.0.1','172.31.255.254','192.168.5.10'])
    assert.deepEqual(endpoint(ip), { host: ip, port: 8443 })
  for (const ip of ['0.0.0.0','::','127.0.0.1','172.15.1.1','172.32.1.1','10.0.0.256','192.168.01.1','8.8.8.8','example.com'])
    assert.throws(() => endpoint(ip))
  for (const port of ['80','15807','55807','5432','65536','8443/'])
    assert.throws(() => endpoint('10.1.2.3',port))
})

test('仅回环握手，校验 PKCS12 密码、私网 IP SAN 和证书链', async () => {
  const root = resolve(import.meta.dirname, '../../../.local')
  mkdirSync(root, {recursive:true})
  const dir = mkdtempSync(join(root,'m610-cert-'))
  const file = join(dir,'server.p12')
  const pass = randomBytes(24).toString('hex')
  const args = ['-keystore',file,'-storetype','PKCS12','-storepass:env','LAS_CHECK_KEY']
  function keytool(...cmd) {
    return execFileSync('keytool', [...cmd,...args], { windowsHide:true,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LAS_CHECK_KEY: pass } })
  }
  try {
    const ip = Object.values(networkInterfaces()).flat().find(i => !i.internal && privateIP(i.address))?.address
    const san = ip && ip !== '192.168.10.11' ? ',ip:' + ip : ''
    keytool('-genkeypair','-keyalg','RSA','-validity','1','-dname','CN=test','-ext','SAN=ip:192.168.10.11' + san)
    const ca = keytool('-exportcert','-rfc')
    const pfx = readFileSync(file)
    const target = endpoint('192.168.10.11')
    await checkCertificate(target, ca, pfx, pass)
    const other = ip === '192.168.10.12' ? '192.168.10.13' : '192.168.10.12'
    await assert.rejects(checkCertificate(endpoint(other),ca,pfx,pass), {code:'ERR_TLS_CERT_ALTNAME_INVALID'})
    await assert.rejects(checkCertificate(target,[],pfx,pass), /self.signed|certificate/i)
    await assert.rejects(checkCertificate(target,ca,pfx,'invalid'))
    if (ip && process.env.LAS_CHECK_BUILD === '1') {
      const pem = join(dir,'ca.pem')
      writeFileSync(pem, ca)
      const env = { SystemRoot: process.env.SystemRoot, LAS_KEYSTORE:file, LAS_TLS_PASSWORD:pass,
        LAS_CA:pem, LAS_JDBC:'jdbc:postgresql://127.0.0.1:56595/annotation_rehearsal',
        LAS_APP_PASSWORD:randomBytes(24).toString('hex') }
      const out = execFileSync(process.execPath,[join(import.meta.dirname,'lan.mjs'),'check',ip],{env,windowsHide:true})
      assert.match(out.toString(), /证书与构建文件检查通过/)
      console.log('PASS 本机网卡与构建预检（仅回环握手）')
    }
  } finally {
    if (existsSync(join(dir,'ca.pem'))) unlinkSync(join(dir,'ca.pem'))
    try { unlinkSync(file) } catch (e) { if (e.code !== 'ENOENT') throw e }
    rmdirSync(dir)
  }
})
