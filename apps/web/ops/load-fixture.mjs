import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { attemptPath, claim, mine, newRound, postDecision, publish, storeGraph, submit } from '../phase-workflow.mjs'
import { session } from './service.mjs'

// 每对账号独立完成一轮。每页 30 句、50 条支持关系，10 页分别组成十个论证单元。
function sample(n) {
  let text=''
  const spans=[]
  for(let i=0;i<300;i++) {
    const start=text.length
    const part=i%30
    if(!part) text+='第'+(1+Math.floor(i/30))+'页\n'
    text+=part<28 ? '第'+n+'批第'+(i+1)+'号送货单经双方签收，收货记录与相应的结算清单一致。\n'
      : part===28 ? '根据同批次的交付凭据，可以认定该批货物已经交付。\n' : '合同约定的付款条件已经满足，买方应付清本批次余款。\n'
    spans.push({start,end:text.length})
  }
  return {text:text.trimEnd(),spans:spans.map((s,i)=>i===299?{...s,end:text.trimEnd().length}:s)}
}

async function member({db,accounts},guide,n) {
  const login='load_'+n
  const {rows:[row]}=await db.query(`WITH u AS (
    INSERT INTO users(login,password_hash) SELECT $1,password_hash FROM users WHERE id=$2 RETURNING id)
    INSERT INTO project_members(project_id,user_id,can_annotate)
    SELECT $3,id,true FROM u RETURNING user_id`,[login,accounts['annotator_a.id'],accounts.project])
  accounts[login]=accounts.annotator_a
  const user=await session(accounts,login)
  await user.write('/guides/'+guide+'/ack',undefined,204,undefined,'PUT')
  return {login,user,id:row.user_id}
}

async function pair(ctx,manager,reviewer,guide,n) {
  const staff=await Promise.all([0,1].map(i=>member(ctx,guide,n*2+i)))
  const [a,b]=staff.map(s=>s.user)
  const users={manager,reviewer,a,b}
  const ids={...ctx.accounts,'annotator_a.id':staff[0].id,'annotator_b.id':staff[1].id}
  const {text,spans}=sample(n)
  const title='并发验收 '+n
  const round=await newRound(users,ids,title,text)
  const labels=await publish(users,round,spans)
  const units=Array.from({length:10},(_,i)=>({id:randomUUID(),name:'A'+(i+1)}))
  const graph={...labels[0].initial_draft.graph,units}
  graph.spans=graph.spans.map((s,i)=>({...s,kind:'proposition',label:i%30<29?'SF':'SM',unit_id:units[Math.floor(i/30)].id}))
  await Promise.all(staff.map(async({user},i)=>{
    const tag=await storeGraph(user,labels[i],graph)
    assert.equal((await submit(user,labels[i],tag)).status,201)
  }))
  const work=await reviewer.get('/work-items/'+round.id)
  const path='/reviews/'+work.current_review_id
  const review=await reviewer.draft(path)
  assert.equal((await postDecision(reviewer,{path,...review},'approve-labels',{})).status,200)
  graph.relations=Array.from({length:500},(_,i)=>{
    const unit=Math.floor(i/50),first=unit*30
    const from=first+(i%50)%28,to=first+(i%50<28?28:29)
    return {id:randomUUID(),type:'S',unit_id:units[unit].id,args:[graph.spans[from].id,graph.spans[to].id]}
  })
  return Promise.all(staff.map(async({login,user})=>{
    const task=await claim(user,await mine(user,round.id))
    const tag=await storeGraph(user,task,graph)
    const api=user.api
    const csrf=await (await api.get('https://127.0.0.1:18495/api/v1/auth/csrf')).json()
    const cookies=(await api.storageState()).cookies
    const cookie=cookies.map(c=>c.name+'='+c.value).join('; ')
    await api.dispose()
    return {login,title,tag,cookie,token:csrf.token,graph,
      path:'/api/v1/projects/'+ids.project+attemptPath(task)+'/draft'}
  }))
}

export async function fixture(ctx,manager,reviewer) {
  const guide=(await manager.get('/guides')).items.find(g=>g.version==='v1.2')
  const sessions=[]
  for(let i=0;i<25;i++) {
    sessions.push(...await pair(ctx,manager,reviewer,guide.guide_version_id,i))
    if(i%5===4) console.log('ready',sessions.length)
  }
  assert.equal(new Set(sessions.map(s=>s.cookie)).size,50)
  // 另用一份已划 300 段、开头仍可选的长文测浏览器选区反馈，避免改动并发保存的任务。
  const [left,right]=await Promise.all([50,51].map(n=>member(ctx,guide.guide_version_id,n)))
  const prefix='本院认为，双方提交的证据能够相互印证，合同约定的付款条件已经满足。'
  const {text,spans}=sample(26)
  const round=await newRound({manager,a:left.user,b:right.user},
    {...ctx.accounts,'annotator_a.id':left.id,'annotator_b.id':right.id},'原文选区反馈',prefix+text)
  const rows=spans.map(s=>({id:randomUUID(),start:s.start+prefix.length,end:s.end+prefix.length,
    kind:'pending',label:null,unit_id:null}))
  await storeGraph(left.user,round.pair[0],{...round.pair[0].initial_draft.graph,spans:rows})
  await Promise.all([left,right].map(m=>m.user.api.dispose()))
  return sessions
}
