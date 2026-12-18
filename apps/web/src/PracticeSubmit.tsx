import { useRef, useState } from 'react'
import { api, ApiError, useAction, type DraftContent } from './projectApi'
import { canSubmit, ConfirmDiagram } from './Submit'
import { ErrorNotice } from './Feedback'
import type { DraftState } from './useDraft'

function disabled(busy: boolean, pending: string | undefined, ready: boolean) {
  return busy || (!pending && !ready)
}

type Props = { draft: DraftState; id: string; lock: (busy: boolean) => void; done: () => void }

export function PracticeSubmit({ draft, id, lock, done }: Props) {
  const action = useAction()
  const [proof, confirm] = useState<DraftContent>()
  const [pending, retain] = useState<string>()
  const [confirming, ask] = useState(false)
  const submitButton = useRef<HTMLButtonElement>(null)
  const checked = proof === draft.value
  const ready = checked && canSubmit(draft)

  function send() {
    if (pending) return post(pending)
    if (ready) ask(true)
  }

  function accept() {
    if (!ready || action.busy) return ask(false)
    ask(false)
    return post(draft.base!.etag!)
  }

  function cancel() {
    ask(false)
    window.requestAnimationFrame(() => submitButton.current?.focus())
  }

  function post(tag: string) {
    retain(tag)
    lock(true)
    return action.run(async () => {
      try {
        await api(null, '/attempts/' + id + '/submit', {
          method: 'POST', headers: { 'If-Match': tag }, data: { diagram_confirmed: true },
        })
        done()
      } catch (error) {
        if (error instanceof ApiError && error.status < 500) {
          retain(undefined)
          lock(false)
          if (error.status === 412) void draft.compare()
        }
        throw error
      }
    })
  }

  return <section className="submission">
    <div className="line">
      {pending ? <small>正在核对本次交卷，重发不会占用重试次数。</small>
        : <ConfirmDiagram draft={draft} checked={checked} confirm={confirm} />}
      <button ref={submitButton} disabled={disabled(action.busy, pending, ready)} onClick={send}>
        {pending ? '核对交卷结果' : '提交练习'}
      </button>
    </div>
    {confirming && <div className="submit-confirm" role="group" aria-label="确认提交练习">
      <div><strong>确认提交练习？</strong><small>交卷后本次作答将只读，不能继续修改。</small></div>
      <div className="actions">
        <button type="button" autoFocus disabled={disabled(action.busy, undefined, ready)} onClick={accept}>确认提交</button>
        <button type="button" className="quiet" disabled={action.busy} onClick={cancel}>取消</button>
      </div>
    </div>}
    <ErrorNotice error={action.error} />
  </section>
}
