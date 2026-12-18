import { useState } from 'react'
import { ListNotice } from './Feedback'
import { useList } from './projectApi'

type Failure = {
  item_id: string; position: number; filename: string; revision: number; attempt: number
  reason: string; occurred_at: string
}
type Props = { project: string; path: string; batch: string }

export function FailureReport(props: Props) {
  const [open, show] = useState(false)
  return <>
    <button className="quiet" onClick={() => show(!open)}>{open ? '收起失败报告' : '查看失败报告'}</button>
    {open && <History {...props} />}
  </>
}

function History({ project, path, batch }: Props) {
  const list = useList<Failure>(project, path + '/failures')
  return <div>
    <div className="line">
      <strong>历次失败 · 含已经重试的文件</strong>
      <div className="actions">
        <button className="quiet" onClick={list.refresh}>刷新报告</button>
        <button disabled={!!list.status || !list.items.length} onClick={() => download(batch,list.items)}>下载失败报告</button>
      </div>
    </div>
    <ListNotice list={list} empty="本批次暂无失败记录。" hint="解析或处理失败的文件会列在这里，可下载失败报告。" />
    {list.items.map(f => <div className="row" key={[f.item_id,f.revision,f.attempt].join('-')}>
      <strong>{f.position} · {f.filename}</strong>
      <small>第 {f.revision} 版 · 第 {f.attempt} 次 · {new Date(f.occurred_at).toLocaleString()}</small>
      <p>{f.reason}</p>
    </div>)}
  </div>
}

function download(batch: string, failures: Failure[]) {
  const data = JSON.stringify({ batch_id: batch, failures },null,2)
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([data], {type:'application/json'}))
  link.download = 'import-failures-' + batch + '.json'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(link.href),1000)
}
