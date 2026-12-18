import { randomBytes } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import EmbeddedPostgres from 'embedded-postgres'

const rehearsal = process.argv.includes('--m5-rehearsal')
const dir = rehearsal ? '../../.local/m5-rehearsal' : '../../.local'
mkdirSync(dir, { recursive: true })
const file = dir + '/credentials.json'
const secret = () => randomBytes(24).toString('hex')
if (!existsSync(file)) {
  writeFileSync(file, JSON.stringify({ admin: secret(), owner: secret(), app: secret() }),
    { mode: 0o600, flag: 'wx' })
}
const { admin, owner, app } = JSON.parse(readFileSync(file, 'utf8'))
const databaseDir = dir + '/postgres'
const port = rehearsal ? 56593 : Number(process.env.LOCAL_DB_PORT ?? 55432)
const firstRun = !existsSync(databaseDir + '/PG_VERSION')
// initdb 把 share 的绝对路径写进初始化 SQL。Windows 中文路径的系统编码会与 UTF-8 冲突。
const tempShare = firstRun && process.platform === 'win32' && /[^\x00-\x7f]/.test(process.cwd())
  ? mkdtempSync(join(tmpdir(), 'annotation-pg-')) : null
export const db = new EmbeddedPostgres({
  databaseDir, port, password: admin, authMethod: 'scram-sha-256',
  initdbFlags: ['--encoding=UTF8', '--locale=C', ...(tempShare ? ['-L', tempShare] : [])],
  postgresFlags: ['-h', '127.0.0.1'],
})
try {
  if (tempShare) {
    const { initdb } = await import('@embedded-postgres/windows-x64')
    cpSync(join(initdb, '../../share'), tempShare, { recursive: true })
  }
  if (firstRun) await db.initialise()
} finally {
  if (tempShare) rmSync(tempShare, { recursive: true })
}
await db.start()

// 运行账号的业务权限随 Flyway 迁移按需授予。
const client = db.getPgClient('postgres', '127.0.0.1')
await client.connect()
try {
  for (const [role, password] of [['annotation_owner', owner], ['annotation_app', app]]) {
    if (!/^[a-f0-9]{48}$/.test(password)) throw Error('本地数据库凭据格式错误')
    if (!(await client.query('SELECT FROM pg_roles WHERE rolname = $1', [role])).rowCount) {
      await client.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}'`)
    }
  }
  const name = rehearsal ? 'annotation_rehearsal' : 'annotation'
  if (!(await client.query('SELECT FROM pg_database WHERE datname = $1', [name])).rowCount) {
    await client.query('CREATE DATABASE ' + name + ' OWNER annotation_owner')
  }
  writeFileSync(dir + '/db.properties',
    `spring.datasource.url=jdbc:postgresql://127.0.0.1:${port}/${name}\nspring.datasource.password=${app}\nspring.flyway.password=${owner}\n`, { mode: 0o600 })
  console.log(`本地数据库已就绪 127.0.0.1:${port}/${name}`)
} finally {
  await client.end()
}
