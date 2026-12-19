// 在 ECS 以 root 执行；仅首次部署使用。凭据、Cookie 和密码不输出、不落盘。
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:https'
import { spawnSync } from 'node:child_process'
import { manage } from '/opt/las-current/apps/web/account.mjs'

const web = '/opt/las-current/apps/web'
const ca = readFileSync('/etc/las/tls/localhost.crt')
const cfg = Object.fromEntries(readFileSync('/etc/las/migrate.env','utf8').trim().split('\n').map(s=>s.split('=')))
const evidence = { at: new Date().toISOString(), checks: [] }
let cookie = ''

async function call(path, status=200, method='GET', body, headers={}) {
  const response = await new Promise((resolve,reject)=>{
    const req = request({ hostname:'127.0.0.1', port:8443, path, method, ca,
      headers:{...(cookie?{Cookie:cookie}:{}),...headers,...(body?{'Content-Length':body.length}:{})}, timeout:10000 },res=>{
      const chunks=[]
      res.on('data',c=>chunks.push(c)).on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}))
    })
    req.on('timeout',()=>req.destroy(Error('HTTPS timeout'))).on('error',reject)
    req.end(body)
  })
  assert.equal(response.status,status,`${method} ${path}`)
  for (const header of response.headers['set-cookie']??[]) {
    if(header.startsWith('__Host-LAS=')) cookie=header.split(';')[0]
  }
  return response
}

async function post(path,data,status=204,key) {
  const csrf=JSON.parse((await call('/api/v1/auth/csrf')).body).token
  let body,headers={'X-CSRF-Token':csrf}
  if(data instanceof FormData) {
    const req=new Request('https://localhost/',{method:'POST',body:data})
    body=Buffer.from(await req.arrayBuffer())
    headers['Content-Type']=req.headers.get('content-type')
  } else {
    body=Buffer.from(JSON.stringify(data))
    headers['Content-Type']='application/json'
  }
  if(key) headers['Idempotency-Key']=key
  return call(path,status,'POST',body,headers)
}

for(let i=0;i<60;i++) {
  try { await call('/health/ready'); break } catch(e) {
    if(i===59) throw e
    await new Promise(r=>setTimeout(r,1000))
  }
}
const page=(await call('/')).body.toString()
for(const asset of page.matchAll(/(?:src|href)="(\/assets\/[^\"]+)"/g)) await call(asset[1])
evidence.checks.push('HTTPS certificate, readiness, HTML and static assets')
await call('/api/v1/me',401)
const anon=await call('/api/v1/auth/csrf')
assert.match(anon.headers['set-cookie'].join(';'),/__Host-LAS=.*Secure/)
assert.match(anon.headers['set-cookie'].join(';'),/HttpOnly/)
evidence.checks.push('Anonymous isolation, CSRF and secure session cookie')

const login='ecs_admin'
const password=randomBytes(32).toString('hex')
const code=await manage(cfg,'create',login,'部署验收（合成数据）')
await post('/api/v1/auth/password',{login,code,password})
await manage(cfg,'superadmin',login)
await post('/api/v1/auth/login',{login,password})
const me=JSON.parse((await call('/api/v1/me')).body)
assert.equal(me.login,login)
assert.equal(me.system_role,'SUPER_ADMIN')
const project=me.projects.find(p=>p.name==='部署验收（合成数据）').project_id
evidence.checks.push('Initial admin activation, login and project authorization')

const text='【部署验收合成文本】\n本院认为，甲已交货，乙应付款。'
const path='/api/v1/projects/'+project+'/documents'
const previewForm=new FormData()
previewForm.set('text',text)
const preview=JSON.parse((await post(path+'/preview',previewForm,200)).body)
const form=new FormData()
for(const [key,value] of Object.entries({text,title:'部署验收文书（合成）',
  original_sha256:preview.original_sha256,reasoning_start:'0',reasoning_end:String(text.length)})) form.set(key,value)
const saved=JSON.parse((await post(path,form,201,randomUUID())).body)
const read=JSON.parse((await call(path+'/'+saved.document_version_id)).body)
assert.equal(read.text,text)
assert.equal(read.original_sha256,preview.original_sha256)
evidence.document_version_id=saved.document_version_id
evidence.project_id=project
evidence.checks.push('Synthetic document preview, freeze and database readback')
await post('/api/v1/auth/logout',{})
await call('/api/v1/me',401)
evidence.checks.push('Logout invalidates session')

const graph=JSON.parse(readFileSync('/opt/las-current/docs/contracts/annotation-graph.example.json','utf8'))
const ids=spawnSync('id',['-u','las'],{encoding:'utf8'})
const gids=spawnSync('id',['-g','las'],{encoding:'utf8'})
const rendered=spawnSync('/opt/las-runtime/node-v24.24.0-linux-x64/bin/node',['render-figures.mjs'],{
  cwd:web,uid:Number(ids.stdout.trim()),gid:Number(gids.stdout.trim()),timeout:60000,maxBuffer:32*1024*1024,
  env:{PATH:'/opt/las-runtime/node-v24.24.0-linux-x64/bin:/usr/bin:/bin',HOME:'/var/lib/las',LANG:'C.UTF-8'},
  input:JSON.stringify({graph,layout:{},unit:'all',format:''}),encoding:'utf8',
})
assert.equal(rendered.status,0,'Chrome figure renderer exited unsuccessfully')
const rows=rendered.stdout.trim().split('\n').map(s=>JSON.parse(s))
assert.equal(rows.length,1)
for(const format of ['svg','png','jpg']) {
  const data=Buffer.from(rows[0].files[format],'base64')
  assert.ok(data.length>100,format)
}
evidence.checks.push('Node + Chrome renderer creates SVG, PNG and JPG as las user')
writeFileSync('/root/las-deployment-smoke.json',JSON.stringify(evidence,null,2)+'\n',{mode:0o600})
console.log(JSON.stringify(evidence,null,2))
