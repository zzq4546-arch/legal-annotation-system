import assert from 'node:assert/strict'

const button = (page,name) => page.getByRole('button',{name,exact:true})
const click = (page,name) => button(page,name).click()
const see = (page,text) => page.getByText(text,{exact:true}).first().waitFor()
const api = process.env.LOCAL_WEB_URL+'/api/v1'
async function inbox(page) {
  const response = await page.request.get(api+'/practice/drills')
  assert.equal(response.status(),200)
  return response.json()
}
async function submit(page,id,data,status) {
  const csrf = await (await page.request.get(api+'/auth/csrf')).json()
  const response = await page.request.post(api+'/practice/drills/'+id,{data,headers:{'X-CSRF-Token':csrf.token}})
  assert.equal(response.status(),status)
}

export async function checkDrills({teacher,room,page,student,other}) {
  const path = '/classes/'+room.class_id+'/drills'
  await teacher.write(path,{question:'support-1',students:['outsider','unknown_student']},409)
  assert.equal((await teacher.get(path)).marks.length,0)
  await click(page,'学情分析')
  await page.getByLabel('教学班级').selectOption(room.class_id)
  await click(page,'发布课堂短练')
  await click(page,'预览练习（1 人）')
  await click(page,'确认发布（1 人）')
  await page.getByRole('status').filter({hasText:'已确认 1 人收到练习'}).waitFor()
  const [lesson] = await inbox(student)
  assert.equal(lesson.question.correct,null)
  assert.equal(lesson.question.explanation,null)
  assert.deepEqual(await inbox(other),[])
  const data = {attempt:1,choice:0}
  await submit(other,lesson.id,data,404)
  await submit(student,lesson.id,{...data,choice:2},400)
  await student.reload()
  await click(student,'开始练习')
  await student.locator('.quiz-answer').first().click()
  await click(student,'提交并看解析')
  await see(student,'再看看这道题')
  await submit(student,lesson.id,data,200)
  await submit(student,lesson.id,{...data,choice:1},409)
  assert.deepEqual((await inbox(student))[0].choices,[0])
  await click(student,'错题回顾')
  await click(student,'查看解析')
  await click(student,'重新练习')
  await student.locator('.quiz-answer').last().click()
  await click(student,'提交并看解析')
  await see(student,'答对了')
  await click(page,'刷新学情')
  await see(page,'outsider　原题首次答错，已改正　·　补练未分派')
  await click(page,'选择补练学生')
  await click(page,'预览练习（1 人）')
  await click(page,'确认发布（1 人）')
  await see(page,'outsider　原题首次答错，已改正　·　补练未交')
  await student.reload()
  await click(student,'开始练习')
  await student.locator('.quiz-answer').first().click()
  await click(student,'提交并看解析')
  await see(student,'答对了')
  await click(page,'刷新学情')
  await see(page,'outsider　原题首次答错，已改正　·　补练首次正确')
  const marks = (await teacher.get(path)).marks
  assert.deepEqual(marks.map(m=>[m.first,m.latest,m.attempts]),[[0,1,2],[0,0,1]])
  assert.deepEqual(await inbox(other),[])
  console.log('通过：短练名单回滚、答案隔离、重试冲突、错题、定向补练与首次成绩保留')
}
