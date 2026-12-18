import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { request, Agent } from 'node:https'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, firefox } from 'playwright-core'
import { lab } from './lab.mjs'
import { prepare, service, session, until, base } from './service.mjs'
import { fixture } from './load-fixture.mjs'

function summary(rows) {
  const sorted=[...rows].sort((a,b)=>a-b)
  assert(sorted.length)
  return {n:sorted.length,p95:Math.ceil(sorted[Math.ceil(sorted.length*.95)-1]),max:Math.ceil(sorted.at(-1))}
}

// 预先取得会话令牌。用持久 HTTPS 连接计时，包含完整请求和响应传输，不把生成测试材料算入网络时间。
function save(agent,s,index) {
  const payload=Buffer.from(JSON.stringify({graph:s.graph,layout:{review_note:'第'+index+'次保存'}}))
  const start=performance.now()
  return new Promise((ok,fail)=>{
    const req=request(base+s.path,{agent,method:'PATCH',timeout:15000,headers:{
      Cookie:s.cookie,'X-CSRF-Token':s.token,'If-Match':s.tag,'Content-Type':'application/json','Content-Length':payload.length
    }},res=>{
      res.resume()
      res.on('error',fail)
      res.on('end',()=>{
        const elapsed=performance.now()-start
        if(res.statusCode!==200 || !res.headers.etag || res.headers.etag===s.tag) {
          const id = res.headers['x-request-id']
          const requestId = /^[0-9a-f-]{36}$/i.test(id) ? id : 'unknown'
          return fail(Error('保存未确认 '+res.statusCode+' 批次 '+index+' request_id='+requestId))
        }
        s.tag=res.headers.etag
        ok(elapsed)
      })
    })
    req.on('timeout',()=>req.destroy(Error('保存超时'))).on('error',fail)
    req.end(payload)
  })
}

async function jobs(manager,payload) {
  const times={}
  const data=new FormData()
  data.set('name','十份材料的批量导入')
  for(let i=1;i<=10;i++) data.append('files',new Blob([
    ('本院认为，双方提交的第'+i+'组签收证据可以相互印证。\n').repeat(300)
  ],{type:'text/plain'}),'材料'+i+'.txt')
  const begin=performance.now()
  const batch=await manager.write('/imports',data,202,crypto.randomUUID())
  times.importMs=Math.ceil(performance.now()-begin)
  const t=performance.now()
  const job=await manager.write('/exports',payload,202,crypto.randomUUID())
  times.packageMs=Math.ceil(performance.now()-t)
  const poll=[]
  await until(async()=>{
    const start=performance.now()
    const [items,result]=await Promise.all([manager.get('/imports/'+batch.batch_id),manager.get('/jobs/'+job.id)])
    poll.push(performance.now()-start)
    assert.equal(items.length,10)
    assert(!items.some(x=>x.state==='FAILED') && result.state!=='FAILED')
    return items.every(x=>x.state==='READY') && result.state==='READY'
  },60000,500)
  return {...times,files:10,results:payload.result_ids.length,progress:summary(poll)}
}

async function openPage(browser,accounts,login) {
  const page=await browser.newPage({ignoreHTTPSErrors:true,viewport:{width:1440,height:900}})
  page.setDefaultTimeout(15000)
  await page.goto(base)
  await page.getByLabel('账号').fill(login)
  await page.getByLabel('密码',{exact:true}).fill(accounts[login])
  await page.getByRole('button',{name:'登录',exact:true}).click()
  await page.getByRole('button',{name:'进入项目'}).click()
  return page
}

async function selectText(browser,accounts) {
  const page=await openPage(browser,accounts,'load_50')
  await page.getByRole('button',{name:'继续标注',exact:true}).click()
  await page.getByRole('button',{name:'开始切分',exact:true}).click()
  await page.locator('.segment-text mark span').nth(299).waitFor({state:'attached'})
  const times=await page.locator('.segment-text mark').evaluate(async mark=>{
    const data=[]
    const frame=()=>new Promise(done=>requestAnimationFrame(done))
    const sel=window.getSelection()
    for(let i=0;i<30;i++) {
      const range=document.createRange()
      range.setStart(mark.firstChild,0)
      range.setEnd(mark.firstChild,i+1)
      await frame()
      const start=performance.now()
      sel.removeAllRanges()
      sel.addRange(range)
      do {
        await frame()
        if(performance.now()-start>2000) throw Error('选区反馈超时')
      } while(document.querySelector('.selection-preview')?.textContent!==range.toString())
      data.push(performance.now()-start)
    }
    return data
  })
  await page.close()
  return summary(times)
}

async function browserCheck(channel,ctx,s) {
  const browser=channel==='firefox' ? await firefox.launch() : await chromium.launch({channel,chromiumSandbox:true})
  try {
    const range=await selectText(browser,ctx.accounts)
    const page=await openPage(browser,ctx.accounts,s.login)
    const errors=[]
    page.on('pageerror',error=>errors.push(error.name))
    const button=name=>page.getByRole('button',{name,exact:true})
    const first=[],selection=[]
    for(let i=0;i<5;i++){
      await button('继续标注').waitFor()
      const start=performance.now()
      await button('继续标注').click()
      await button('开始建关系').click()
      await page.locator('[data-node]').nth(799).waitFor({state:'attached'})
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))))
      first.push(performance.now()-start)
      // 在真实浏览器内对图元发送键盘选择事件，等选中状态更新和下一次绘制。
      const samples=await page.evaluate(async()=>{
        const list=[...document.querySelectorAll('[data-node]')]
        const frame=()=>new Promise(done=>requestAnimationFrame(done))
        const times=[]
        for(let i=0;i<8;i++){
          const node=list[i*7]
          await frame()
          const start=performance.now()
          node.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
          await frame()
          if(node.getAttribute('data-active')!=='true') throw Error('选择未生效')
          times.push(performance.now()-start)
        }
        return times
      })
      selection.push(...samples)
      if(i<4) await button('返回任务').click()
    }
    await page.setViewportSize({width:390,height:844})
    assert.equal(await page.locator('[data-node]').count(),800)
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1))
    await page.getByLabel('显示单元').selectOption({index:1})
    await page.waitForFunction(()=>document.querySelectorAll('[data-node]').length===80)
    await page.screenshot({path:join(ctx.dir,channel+'.png')})
    assert.deepEqual(errors,[])
    return {channel,version:browser.version(),first:summary(first),selection:summary(selection),range}
  } finally { await browser.close() }
}

await lab(async ctx=>{
  const payload=await prepare(ctx.db,ctx.accounts)
  const selection=await ctx.db.query("SELECT id FROM final_results WHERE project_id=$1 ORDER BY signed_at LIMIT 3",[ctx.accounts.project])
  payload.result_ids=selection.rows.map(x=>x.id)
  assert.equal(payload.result_ids.length,3)
  await service(ctx,ctx.port,async()=>{
    const manager=await session(ctx.accounts,'manager')
    const reviewer=await session(ctx.accounts,'reviewer')
    const rows=await fixture(ctx,manager,reviewer)
    const agent=new Agent({keepAlive:true,maxSockets:50,ca:readFileSync(join(ctx.dir,'tls-'+ctx.port+'.pem'))})
    const saveTimes=[]
    let running=true,index=0
    const round=async()=>{
      const n=++index
      return Promise.all(rows.map(s=>save(agent,s,n)))
    }
    const firstRound=await round()
    const cold=summary(firstRound)
    console.log('first burst',cold)
    const load=(async()=>{
      do {
        saveTimes.push(...await round())
        await sleep(800)
      } while(running || index<5)
    })()
    load.catch(()=>{running=false})
    let tasks
    const browsers=[]
    try {
      tasks=await jobs(manager,payload)
      console.log('jobs',tasks)
      for(const channel of ['chrome','msedge','firefox']){
        const sample=await browserCheck(channel,ctx,rows[0])
        console.log('browser',sample)
        browsers.push(sample)
      }
    } finally {
      running=false
      try { await load } finally {
        agent.destroy()
        await manager.api.dispose()
        await reviewer.api.dispose()
      }
    }
    // 验证每个会话最后的图、备注与实际修订次数，排除空响应、丢写或串写。
    for(const s of rows) {
      const progress=s.path.split('/').at(-2)
      const {rowCount}=await ctx.db.query(`SELECT FROM drafts WHERE progress_id=$1
        AND revision=$2 AND payload=$3::jsonb AND layout->>'review_note'=$4`,
        [progress,index+1,JSON.stringify(s.graph),'第'+index+'次保存'])
      assert.equal(rowCount,1)
    }
    const saves=summary([...firstRound,...saveTimes])
    const report={sessions:rows.length,spans:300,relations:500,rounds:index,verified:rows.length,cold,saves,tasks,browsers}
    writeFileSync(join(ctx.dir,'load.json'),JSON.stringify(report,null,2))
    console.log('measured saves',saves)
    assert(cold.p95<500 && saves.p95<500 && tasks.importMs<2000 && tasks.packageMs<2000 && tasks.progress.max+500<5000)
    assert(browsers.every(b=>b.first.p95<2500 && b.selection.p95<100 && b.range.p95<100))
    console.log('PASS M5-06')
  })
})
