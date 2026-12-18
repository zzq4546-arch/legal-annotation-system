import { useState } from 'react'
import { AssignmentFields } from './Documents'
import { CreationStatus, ErrorNotice } from './Feedback'
import { useCreation, useList, type GuideRef, type Member } from './projectApi'
import type { Context, Item, Result } from './importApi'

const slots = [['标注员甲','ANNOTATE'],['标注员乙','ANNOTATE'],['主裁','LEAD_REVIEW']]
type Props = Context & { items: Item[] }

export function BatchDispatch(props: Props) {
  const items = props.items.filter(row => row.state === 'CONFIRMED')
  if (!items.length) return null
  return <DispatchForm {...props} items={items} key={items.map(row => row.item_id).join(',')} />
}

function DispatchForm({ project, path, items, refresh }: Props) {
  const members = useList<Member>(project, '/members')
  const guides = useList<GuideRef>(project, '/guides')
  const [filter, select] = useState('')
  const [error, warn] = useState('')
  const [chosen, choose] = useState<string[]>([])
  const create = useCreation<Result>(project, path + '/dispatch', refresh)
  const types = [...new Set(items.map(row => row.case_type))]
  const visible = filter ? items.filter(row => row.case_type === types[Number(filter)]) : items

  function assign(data: FormData) {
    if (!chosen.length) return warn('请勾选已确认的文书。')
    if (!window.confirm('为选中的 ' + chosen.length + ' 份文书分别创建双人正式任务？')) return
    warn('')
    void create.send({
      item_ids: chosen, title: data.get('title'), guide_version_id: data.get('guide'),
      annotator_ids: [data.get('0'),data.get('1')], lead_user_id: data.get('2'),
    })
  }

  return <section>
    <h2>批量分派</h2>
    <small>切换案例类型会清空勾选。</small>
    <form onSubmit={e => { e.preventDefault(); assign(new FormData(e.currentTarget)) }}>
      <fieldset disabled={create.pending}>
        <label>按案例类型筛选<select value={filter} onChange={e => { select(e.target.value); choose([]) }}>
          <option value="">全部已确认</option>
          {types.map((name,i) => <option key={i} value={i}>{name || '未填类型'}</option>)}
        </select></label>
        <label className="check"><input type="checkbox" checked={chosen.length === visible.length}
          onChange={e => choose(e.target.checked ? visible.map(row => row.item_id) : [])} />全选当前列表</label>
        {visible.map(row => <label key={row.item_id} className="check">
          <input type="checkbox" checked={chosen.includes(row.item_id)} onChange={e => choose(
            e.target.checked ? [...chosen,row.item_id] : chosen.filter(id => id !== row.item_id)
          )} />{row.position} · {row.title} · {row.case_type || '未填类型'}
        </label>)}
        <label>任务名称前缀<input name="title" required maxLength={160} /></label>
        {members.status || guides.status}
        <AssignmentFields members={members.items} guides={guides.items} slots={slots} />
        <button disabled={!chosen.length}>分派所选 {chosen.length} 份</button>
      </fieldset>
    </form>
    <ErrorNotice error={error} />
    <CreationStatus action={create} label="批量分派" />
  </section>
}
