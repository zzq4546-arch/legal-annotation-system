import { useState } from 'react'
import { Icon } from './Studio'

const sentences = ['小明推测刚下过雨。', '他看到地面上有水迹。']
const prompts = ['先点出提供理由的句子', '再点出它支持的结论', '检查箭头，从理由指向结论']

export function FirstLesson({ back }: { back: () => void }) {
  const [marks, set] = useState<number[]>([])
  const [checked, check] = useState(false)
  function change(next: number[]) { set(next); check(false) }
  function pick(i: number) {
    const index = marks.indexOf(i)
    change(index < 0 ? [...marks, i] : marks.slice(0, index))
  }
  return <div className="lesson-detail">
    <button className="text-button" onClick={back}><Icon name="返回"/>返回学习首页</button>
    <h2>给两句话连一条箭头</h2>
    <p>试做不计分。点击已选的句子可以取消选择。</p>
    <div className="lesson-box">
      <small>阅读原文</small>
      <div className="sentence-pair">{sentences.map((text, i) =>
        <button key={text} aria-pressed={marks.includes(i)} onClick={() => pick(i)}>
          {text}{marks.includes(i) && <b>{marks[0] === i ? '理由' : '结论'}</b>}
        </button>)}</div>
    </div>
    <h3 aria-live="polite">{prompts[marks.length]}</h3>
    <div className="lesson-arrow">
      <span>{sentences[marks[0]] ?? '等待选择理由'}</span><Icon name="进入"/>
      <span>{sentences[marks[1]] ?? '等待选择结论'}</span>
    </div>
    <div className="lesson-line">
      <button className="quiet" disabled={!marks.length} onClick={() => change(marks.slice(0,-1))}>撤销上一步</button>
      <button className="ink" disabled={marks.length !== 2} onClick={() => check(true)}>检查我的标注</button>
    </div>
    {checked && <div className="lesson-note" role="status">
      <strong>{marks[0] === 1 ? '方向正确' : '箭头画反了'}</strong>
      <p>水迹是直接观察到的现象，下雨是据此推测的结论。箭头从水迹指向下雨。</p>
      <button className="quiet" onClick={() => change([])}>再试一次</button>
    </div>}
  </div>
}

const topics = [
  ['支持关系','哪句话回答了“为什么”？用箭头从理由指向它支持的结论。','窗外树枝在晃动 → 外面可能有风。'],
  ['命题识别','先区分对事实的描述和说话人作出的评价。','“小周周一交了作业”描述事实。“这份作业值得满分”表达评价。'],
  ['反驳关系','找出使原有说法更难成立的那条理由。','“我今天在馆内借到了书”质疑了“图书馆今天全天闭馆”。'],
]

export function Concepts({ trial }: { trial: () => void }) {
  return <><h2>知识点</h2>{topics.map(([title, hint, example]) =>
    <div key={title} className="lesson-box"><h3>{title}</h3><p>{hint}</p><p>例如，{example}</p>
      {title === '支持关系' && <button className="quiet" onClick={trial}>试做原文标注</button>}
    </div>)}</>
}
