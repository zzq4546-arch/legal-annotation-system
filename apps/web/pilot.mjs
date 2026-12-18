import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { chromium, request } from 'playwright-core'
import { client } from './workflow-api.mjs'
import { newRound, publish, sampleRound, claim, mine, postDecision, storeGraph } from './phase-workflow.mjs'
import { submitPair, sign } from './teaching-samples.mjs'

// 只在启动器的独立副本中运行。地址固定，绝不接收外部登录地址。
const base = 'http://127.0.0.1:15807'
const dir = '../../.local/'
const state = dir+'pilot.json'
const roles = [
  ['manager','负责人'], ['annotator_a','标注员甲'], ['annotator_b','标注员乙'],
  ['reviewer','主裁'], ['teacher','教师'], ['student_a','学生甲'], ['student_b','学生乙'], ['outsider','未分派用户']
]
const accounts = Object.fromEntries(readFileSync(dir+'accounts.properties','utf8')
  .split(/\r?\n/).filter(s=>s.includes('=')).map(s=>s.split('=')))
assert(roles.every(([id])=>accounts[id] && accounts[id+'.id']), '试点账号不完整')
const sessions = []
async function login(id, api) {
  const path = base+'/api/v1/auth/'
  const {token} = await (await api.get(path+'csrf')).json()
  const res = await api.post(path+'login',{maxRedirects:0,headers:{'X-CSRF-Token':token},
    data:{login:id,password:accounts[id]}})
  assert.equal(res.status(),204,'试点登录失败 '+id)
  return client(base,accounts.project,{request:api})
}
async function session(id) {
  const api = await request.newContext()
  sessions.push(api)
  return login(id,api)
}

// 合成定稿通过双人提交、主裁审核和签发，额外验证六类非命题在导出后原样保留。
const labels = ['IS','SF','SM','AS','SS','JG','JD','Non-O']
async function signedExample(users) {
  const {a,b,reviewer} = users
  const parts = ['争议在于是否付款。','收据记载甲已付款。','故确认甲已履行付款义务。','本院予以认可。',
    '综上所述，','依照示例条款，','驳回其余请求。','附注。']
  const round = await newRound(users,accounts,'合成示例 · 付款争议',parts.join(''))
  let end = 0
  const tasks = await publish(users,round,parts.map(text=>({start:end,end:end+=text.length})))
  const graph = structuredClone(tasks[0].initial_draft.graph)
  const unit_id = crypto.randomUUID()
  graph.units = [{id:unit_id,name:'A1'}]
  graph.spans = graph.spans.map((s,i)=> i===1 || i===2
    ? {...s,kind:'proposition',label:labels[i],unit_id}
    : {...s,kind:'non_proposition',label:labels[i],unit_id:null})
  await submitPair([a,b],tasks,graph,false)
  const work = await reviewer.get('/work-items/'+round.id)
  const path = '/reviews/'+work.current_review_id
  const approved = await postDecision(reviewer,{path,...await reviewer.draft(path)},'approve-labels',{})
  assert.equal(approved.status,200)
  const next = await Promise.all([a,b].map(async u=>claim(u,await mine(u,round.id))))
  graph.relations = [{id:crypto.randomUUID(),type:'S',unit_id,args:graph.spans.slice(1,3).map(s=>s.id)}]
  await submitPair([a,b],next,graph,true)
  await sign(reviewer,round.id,graph)
  return (await reviewer.get('/work-items/'+round.id)).result_id
}

async function seed() {
  assert(!existsSync(state),'不能重复初始化')
  const manager = await session('manager')
  assert.equal((await manager.get('/work-items')).items.length,0)
  const put = (path,data)=>manager.write(path,data,200,undefined,'PUT')
  await put('/members',{login:'teacher',previous:[],capabilities:['TEACH','PUBLISH_EXAMPLES']})
  await put('/members',{login:'manager',previous:['MANAGE_WORK'],capabilities:['MANAGE_WORK','EXPORT']})
  const a = await session('annotator_a'), b = await session('annotator_b')
  const users = {manager:await session('manager'),reviewer:await session('reviewer'),a,b}
  const guide = (await users.manager.get('/guides')).items.find(g=>g.version==='v1.2')
  for (const u of [a,b]) await u.write('/guides/'+guide.guide_version_id+'/ack',undefined,204,undefined,'PUT')
  const result = await signedExample(users)
  const teacher = await session('teacher')
  const room = await teacher.write('/classes',{name:'试点体验班'},201,crypto.randomUUID())
  const path = '/classes/'+room.class_id+'/members'
  for (const login of ['student_a','student_b']) {
    const {revision} = await teacher.get(path)
    await teacher.write(path,{login,revision,enrolled:true},200,undefined,'PUT')
  }
  await teacher.write('/examples',{class_id:room.class_id,result_ids:[result],title:'付款争议练习',
    opens_at:new Date(Date.now()-60000).toISOString(),closes_at:new Date(Date.now()+90*86400000).toISOString(),
    release_policy:'AFTER_SUBMISSION',retry_limit:1},201,crypto.randomUUID())
  const simple = await newRound(users,accounts,'起步练习 · 四字切分','甲乙丙丁')
  const nested = await sampleRound(users,accounts)
  // 表 9 的关系阶段留给双方继续编辑，两份草稿分别存储。
  for (const [i,u] of [a,b].entries()) {
    await storeGraph(u,nested.pair[i],nested.graph,{review_note:'沿用指南表 10，P1 未被引用，请复核。'})
  }
  writeFileSync(state,JSON.stringify({result,simple:simple.id,nested:nested.id}),{flag:'wx'})
  console.log('已准备四字切分、指南嵌套图、付款争议定稿和班级练习。')
}

async function check() {
  const {result,simple,nested} = JSON.parse(readFileSync(state))
  const manager = await session('manager')
  const data = await manager.get('/results/'+result+'/export')
  assert.deepEqual(data.graph.spans.map(s=>s.label),labels)
  assert.deepEqual(data.graph.relations[0].args,data.graph.spans.slice(1,3).map(s=>s.id))
  for (const id of ['annotator_a','annotator_b']) {
    const user = await session(id)
    assert(await mine(user,simple))
    assert(await mine(user,nested))
  }
  console.log('PASS T05 六类非命题导出、关系参数、两轮双人分派')
}

// 浏览器临时目录在关闭会话后会清空。每次下载保留独立文件，且不信任下载名里的路径。
const output = resolve('../../..')
async function keepDownload(download) {
  const folder = resolve(output,'downloads')
  mkdirSync(folder,{recursive:true})
  const name = download.suggestedFilename().replace(/[^\p{L}\p{N}._-]/gu,'_').slice(-110)
  const target = resolve(folder,crypto.randomUUID()+'-'+name)
  await download.saveAs(target)
  console.log('下载已保存 '+target)
  return target
}

async function checkLogin(browser) {
  const page = await browser.newPage({viewport:{width:390,height:844}})
  try {
    const ready = page.waitForResponse(base+'/actuator/health/readiness')
    await page.goto(base)
    await page.getByRole('button',{name:'登录',exact:true}).waitFor()
    assert.equal((await ready).status(),200)
    assert.equal(await page.locator('.health').count(),0)
    assert.equal(await page.locator('form input').count(),2)
    await page.getByRole('button',{name:'密码帮助'}).click()
    await page.getByLabel('设置码').waitFor()
    await page.getByRole('button',{name:'返回登录'}).click()
    await page.getByLabel('密码',{exact:true}).waitFor()
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    console.log('PASS 窄屏登录、静默连接检查、密码帮助和返回')
  } finally { await page.close() }
}

async function windows(test) {
  let browser
  const pending = new Set()
  const input = createInterface({input:process.stdin,output:process.stdout})
  async function open([id,name]) {
    if (!browser?.isConnected()) browser = await chromium.launch({channel:'chrome',headless:test})
    const context = await browser.newContext({viewport:test ? {width:1380,height:900} : null})
    // 在独立 Cookie 容器内登录，密码不写入网址、剪贴板或浏览器脚本。
    let actor
    try { actor = await login(id,context.request) }
    catch (error) { await context.close(); throw error }
    const page = await context.newPage()
    let saved
    page.on('download', download=>{
      const task = keepDownload(download)
      saved = task
      pending.add(task)
      task.catch(()=>console.error('下载未完成，请检查磁盘空间后重新下载。'))
        .finally(()=>pending.delete(task))
    })
    await page.goto(base)
    await page.getByText(id,{exact:true}).first().waitFor({timeout:10000})
    if (test) {
      const student = id.startsWith('student_')
      if (student) {
        await page.getByRole('button',{name:'班级练习'}).first().click()
        await page.getByText(/付款争议练习/).first().waitFor()
      } else if (id==='outsider') {
        await page.getByText('暂无可访问的项目。').waitFor()
      } else {
        await page.getByRole('button',{name:'进入项目'}).click()
        await page.getByText(({manager:'文书导入',teacher:'发布样例',reviewer:'任务轮次'})[id] ?? '我的任务',
          {exact:true}).first().waitFor()
        if (id==='manager') {
          await page.getByRole('button',{name:'收起侧栏'}).click()
          await page.getByRole('button',{name:'展开侧栏'}).click()
          await page.keyboard.press('Control+k')
          const find = page.getByRole('searchbox',{name:'搜索功能'})
          await find.fill('质量')
          await find.press('Enter')
          await page.getByRole('heading',{name:'质量看板',exact:true}).waitFor()
          await page.keyboard.press('Control+k')
          await find.press('Escape')
          await page.getByRole('dialog').waitFor({state:'hidden'})
          console.log('PASS 侧栏折叠、快捷搜索、键盘跳转与取消')
          const {result} = JSON.parse(readFileSync(state))
          await page.getByRole('button',{name:'定稿下载'}).click()
          const download = page.waitForEvent('download')
          await page.locator('article').filter({hasText:result}).getByRole('button',{name:'下载 JSON'}).click()
          await download
          const path = await saved
          await context.close()
          assert.deepEqual(JSON.parse(readFileSync(path)).graph.spans.map(s=>s.label),labels)
          console.log('PASS 关闭窗口后下载仍可读取')
        } else if (id==='annotator_a') {
          // 试用者可以再建同名轮次，测试只打开预置分派，避免误领其他任务。
          const {nested} = JSON.parse(readFileSync(state))
          const seeded = await mine(actor,nested)
          const search = page.getByRole('searchbox',{name:'搜索我的任务'})
          await search.fill('表 9')
          const row = page.locator('[data-assignment="'+seeded.assignment_id+'"]')
          await row.getByRole('button',{name:'继续标注'}).click()
          const fontSize = () => page.locator('.task-preview .reading').first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize))
          const before = await fontSize()
          await page.getByRole('button',{name:'放大正文'}).click()
          assert(await fontSize()>before)
          await page.getByRole('button',{name:'开始建关系'}).click()
          await page.getByText('R3 · S(M(J(P4,P5),P2),P6)',{exact:true}).first().waitFor()
          await page.getByText('R7 · S(M(J(P8,P6),P3),P9)',{exact:true}).first().waitFor()
          await page.getByRole('button',{name:'全屏',exact:true}).click()
          await page.getByRole('button',{name:'退出全屏'}).click()
          await page.waitForFunction(()=>!document.fullscreenElement)
          await page.getByRole('button',{name:'编辑关系',exact:true}).click()
          await page.waitForFunction(()=>scrollY>0)
          await page.getByRole('button',{name:'回到图示'}).click()
          await page.setViewportSize({width:390,height:844})
          await page.emulateMedia({reducedMotion:'reduce'})
          assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
          console.log('PASS 搜索预置任务、放大正文、指南嵌套图续作、全屏与窄屏')
        }
      }
    }
    console.log('已打开 '+name+' '+id)
  }
  try {
    if (test) {
      browser = await chromium.launch({channel:'chrome'})
      await checkLogin(browser)
      for (const role of roles) await open(role)
      console.log('PASS 八个独立 Chrome 会话')
      return
    }
    console.log('仅限本机体验。结束前保存所有窗口的修改，输入 0 关闭全部试点窗口和服务。')
    console.log('下载和问题记录目录 '+output)
    let choice = '1'
    while (true) {
      try {
        if (/^[1-8]$/.test(choice)) await open(roles[Number(choice)-1])
        else if (choice==='9') {
          const note = (await input.question('请写角色、操作、期望和实际表现，勿填真实案情或密码。空行取消 > ')).trim()
          if (note) {
            const file = resolve(output,'feedback.jsonl')
            appendFileSync(file,JSON.stringify({time:new Date().toISOString(),note})+'\n')
            console.log('已保存到 '+file)
          }
        } else if (choice==='0') {
          if ((await input.question('请确认所有窗口已保存。再次输入 0 退出，回车继续 > ')).trim()==='0') break
        }
      } catch (error) {
        console.error('操作未完成，请核对 Chrome、账号权限或文件目录。其他窗口仍可使用。',error.message)
      }
      console.log(roles.map(([,name],i)=>(i+1)+' '+name).join('  '))
      choice = (await input.question('输入角色编号后回车，9 记录问题，0 退出 > ')).trim()
    }
  } finally {
    input.close()
    await Promise.allSettled(pending)
    await browser?.close()
  }
}
try {
  const mode = process.argv[2]
  if (mode==='seed') await seed()
  else if (mode==='verify-upgrade') {
    const {nested} = JSON.parse(readFileSync(state))
    await session('manager')
    for (const id of ['annotator_a','annotator_b']) assert(await mine(await session(id),nested))
    console.log('PASS 原负责人、标注员和双人分派可读取')
  }
  else if (mode==='check') { await check(); await windows(true) }
  else if (mode==='open') await windows(false)
  else throw Error('请使用试点启动器')
} finally {
  for (const api of sessions) await api.dispose()
}
