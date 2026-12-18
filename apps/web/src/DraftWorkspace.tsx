import { useEffect, useState, type MouseEvent } from 'react'
import { Icon } from './Studio'
import { locateTarget } from './locateTarget'
import { useSaveShortcut } from './useDraftSync'
import { draftPath, type Draft } from './draftApi'
import { useDraft, type DraftState } from './useDraft'
import { ErrorNotice } from './Feedback'
import { RelationEditor } from './RelationEditor'
import { LabelEditor } from './LabelEditor'
import { stageName } from './reviewApi'
import { Submit } from './Submit'
import { SegmentEditor } from './SegmentEditor'
import type { Assignment, DraftContent } from './projectApi'
import type { Segment } from './segments'

type Props = {
  project: string
  assignment: Assignment
  initial: DraftContent
  blocked: boolean
  setDirty: (dirty: boolean) => void
  close: (reason?: string) => void
  back: (stale: boolean) => void
}

export function DraftWorkspace({ project, assignment, initial, blocked, setDirty, close, back }: Props) {
  const source = assignment.document
  const [progress] = useState(assignment.my_progress)
  const path = draftPath(assignment.assignment_id, progress.progress_id)
  const outdated = progress.progress_id !== assignment.my_progress.progress_id
  const draft = useDraft(project, path, initial, blocked || outdated)
  const [submitting, setSubmitting] = useState(false)
  const [editorKey, resetEditor] = useState(0)

  useEffect(() => {
    setDirty(submitting || draft.dirty || !!draft.conflict)
    return () => setDirty(false)
  }, [draft.dirty, draft.conflict, submitting, setDirty])

  useEffect(() => {
    if (draft.rejection) close(draft.rejection)
  }, [draft.rejection, close])

  // 改用另一份草稿时才清空选区和撤销记录，普通保存不打断定位。
  function choose(latest: Draft, keepCopy: boolean) {
    if (keepCopy) draft.redo(latest)
    else draft.restore(latest)
    resetEditor(key => key + 1)
  }

  if (draft.rejection) return null
  return <div className="segmentation">
    {!blocked && <>
      <div className="line">
        <div>
          <h2>{source.title} · {stageName(progress.phase)}</h2>
          <small>正文第 {source.version_no} 版 · 指南 {assignment.guide.version} · 第 {progress.attempt} 次</small>
        </div>
        <button className="quiet" onClick={() => back(outdated || !!draft.stale)}>返回任务</button>
      </div>
      <DraftPanel draft={draft} outdated={outdated} text={source.text} choose={choose} phase={progress.phase} locateSubmit />
    </>}
    <Editor phase={progress.phase} key={editorKey} source={source} draft={draft} blocked={blocked} submitting={submitting} />
    {draft.base && <div hidden={blocked} className="submission-end" tabIndex={-1} aria-label="提交区">
      <Submit project={project} path={path} assignment={assignment} draft={draft}
        lock={setSubmitting} close={close} />
    </div>}
  </div>
}

function stageEditor(phase: string) {
  return phase === 'LABELING' ? LabelEditor : RelationEditor
}

function Editor({ source, draft, blocked, submitting, phase }: {
  phase: string
  source: Assignment['document']; draft: DraftState; blocked: boolean; submitting: boolean
}) {
  if (!draft.value) return null
  const locked = draft.locked || submitting
  if (phase !== 'SEGMENTING') {
    const Stage = stageEditor(phase)
    return blocked ? null : <Stage source={source} value={draft.value} change={draft.change} locked={locked} />
  }
  return <SegmentEditor source={source} segments={draft.segments}
    edit={draft.edit} blocked={blocked} locked={locked} />
}

type Tone = 'saved' | 'dirty' | 'saving' | 'checking' | 'warning' | 'error' | 'conflict' | 'offline' | 'reference' | 'empty'

type SaveView = { tone: Tone; text: string; hint: string }

const STATUS_TEXT: Record<Exclude<Tone, 'saved'>, string> = {
  dirty: '本页有未保存的修改',
  saving: '正在保存…',
  checking: '正在核对服务器版本…',
  warning: '连接中断 · 保存结果待核对',
  error: '保存失败，修改尚未保存',
  conflict: '版本冲突 · 已暂停保存',
  offline: '离线 · 修改仅保留在本页',
  reference: '本页保留了参考副本',
  empty: '尚未创建草稿',
}
const STATUS_HINT: Record<Tone, string> = {
  saved: '修改后会自动保存。',
  dirty: '停止编辑后会自动保存，也可立即保存。',
  saving: '正在保存修改，可继续编辑。',
  checking: '正在核对服务器版本，请稍候。',
  warning: '可继续编辑；恢复后会自动核对，也可立即核对。请勿刷新或关闭页面。',
  error: '本页内容仍保留，请重新保存或检查网络。',
  conflict: '请在下方核对两份内容，选择重做或采用最新版。',
  offline: '联网后会自动核对，请保留本页，勿刷新或关闭。',
  reference: '正在最新版上重做，保存成功后会清除参考副本。',
  empty: '完成第一次修改后会自动保存。',
}

function baseTone(draft: DraftState): Tone {
  if (draft.reference) return 'reference'
  return draft.base?.revision ? 'saved' : 'empty'
}

function quietTone(draft: DraftState): Tone {
  if (draft.recovery) return 'warning'
  if (draft.error) return 'error'
  if (draft.modified) return 'dirty'
  return baseTone(draft)
}

function statusTone(draft: DraftState): Tone {
  if (draft.conflict) return 'conflict'
  if (draft.offline) return 'offline'
  if (draft.activity === 'checking') return 'checking'
  if (draft.activity === 'saving') return 'saving'
  return quietTone(draft)
}

function statusView(draft: DraftState): SaveView {
  const tone = statusTone(draft)
  if (tone === 'saved') return { tone, text: '已保存 · 第 ' + (draft.base?.revision ?? 0) + ' 版', hint: STATUS_HINT.saved }
  return { tone, text: STATUS_TEXT[tone], hint: STATUS_HINT[tone] }
}

function isBusy(tone: Tone) {
  return tone === 'saving' || tone === 'checking'
}

function busyLabel(tone: Tone) {
  return tone === 'checking' ? '核对中…' : '保存中…'
}

function saveLabel(tone: Tone) {
  if (tone === 'warning') return '立即核对'
  if (tone === 'error') return '重新保存'
  return '保存草稿'
}

function needsSave(tone: Tone, draft: DraftState) {
  if (!draft.canSave) return false
  return tone === 'dirty' || tone === 'error' || tone === 'warning'
}

function shortcutEnabled(draft: DraftState, outdated: boolean) {
  return !outdated && !draft.stale && !draft.locked
}

function SaveState({ tone, text }: { tone: Tone; text: string }) {
  if (tone === 'saved') return <div className="save-state" data-tone="saved" aria-live="polite">
    <span className="save-check" aria-hidden="true"><Icon name="勾选" size={15}/></span><strong>{text}</strong>
  </div>
  if (isBusy(tone)) return <div className="save-state" data-tone={tone} aria-live="polite">
    <span className="save-spinner" aria-hidden="true"/><strong>{text}</strong>
  </div>
  return <div className="save-state" data-tone={tone} aria-live="polite"><strong>{text}</strong></div>
}

function SaveAction({ draft, tone, locate }: { draft: DraftState; tone: Tone; locate: (button: HTMLElement) => void }) {
  if (tone === 'conflict') return <button type="button" className="quiet" onClick={event => locate(event.currentTarget)}>查看冲突</button>
  if (isBusy(tone)) return <button type="button" disabled>{busyLabel(tone)}</button>
  if (needsSave(tone, draft)) return <button type="button" onClick={draft.save}>{saveLabel(tone)}</button>
  return null
}

export function DraftPanel({ draft, text, choose, outdated, phase, locateSubmit = false }: CompareProps & {
  outdated: boolean; phase?: string; locateSubmit?: boolean
}) {
  useSaveShortcut(shortcutEnabled(draft, outdated), draft.canSave, draft.save)
  if (outdated || draft.stale) return <section role="alert">
    <strong>尝试已更新 · 本页只读</strong>
    <small>请先核对本页内容，再返回任务打开最新尝试。本页修改不会写入新尝试。</small>
  </section>
  return <>
    <SaveBar draft={draft} phase={phase} locateSubmit={locateSubmit} />
    <Comparison text={text} draft={draft} choose={choose} />
  </>
}

function SaveBar({ draft, phase, locateSubmit }: { draft: DraftState; phase?: string; locateSubmit: boolean }) {
  if (draft.activity === 'loading') return <div role="status">正在读取本人草稿…</div>
  if (!draft.base) return <section>
    <ErrorNotice error={draft.error ?? ''} />
    <button onClick={draft.load}>重新读取草稿</button>
  </section>
  return <DraftStatus draft={draft} phase={phase} locateSubmit={locateSubmit} />
}

function locateButton(event: MouseEvent<HTMLButtonElement>, selector: string) {
  locateTarget(event.currentTarget, selector)
}

function DraftStatus({ draft, phase, locateSubmit }: { draft: DraftState; phase?: string; locateSubmit: boolean }) {
  const view = statusView(draft)
  return <div className="draft-bar line" data-tone={view.tone}>
    <div className="draft-status">
      <SaveState tone={view.tone} text={view.text} />
      <small className="save-hint">{view.hint}</small>
      <ErrorNotice error={draft.error ?? ''} />
    </div>
    <div className="actions">
      {phase === 'RELATING' && <>
        <button type="button" className="quiet to-diagram" onClick={event => locateButton(event, '.diagram')}>回到图示</button>
        <button type="button" className="quiet to-links" onClick={event => locateButton(event, '.diagram + .columns')}>编辑关系</button>
      </>}
      {locateSubmit && <button type="button" className="quiet to-submit" onClick={event => locateButton(event, '.submission-end')}>定位提交区</button>}
      <SaveAction draft={draft} tone={view.tone} locate={button => locateTarget(button, '.draft-compare')}/>
    </div>
  </div>
}

type CompareProps = {
  text: string
  draft: DraftState
  choose: (latest: Draft, keepCopy: boolean) => void
}

function copyText(value: DraftContent, original: string) {
  return value.text ?? original
}

function Comparison({ text, draft, choose }: CompareProps) {
  if (draft.conflict) return <section className="draft-compare">
    <strong role="alert">其他窗口已保存新版本。本页修改仍在。</strong>
    {draft.conflict.latest
      ? <CompareVersions text={text} draft={draft} choose={choose} latest={draft.conflict.latest} />
      : <button disabled={draft.activity !== 'idle'} onClick={draft.compare}>重新读取最新版</button>}
  </section>
  if (!draft.reference || !draft.base) return null
  return <section className="draft-compare">
    <strong>正在第 {draft.base.revision} 版上重做</strong>
    <small>请在下方编辑器逐项重做。保存成功后将清除参考副本。</small>
    <ReadOnlyList title="本页原副本" text={copyText(draft.reference, text)} segments={draft.reference.graph.spans} />
    <button className="quiet" onClick={() => {
      if (window.confirm('清除本页参考副本吗？编辑器里的区间会保留。')) draft.dismissReference()
    }}>清除参考副本</button>
  </section>
}

function CompareVersions({ text, draft, choose, latest }: CompareProps & { latest: Draft }) {
  function adopt() {
    if (window.confirm('确定放弃本页未保存的修改，采用服务器最新版吗？')) choose(latest, false)
  }
  return <>
    <div className="pair">
      <ReadOnlyList title="本页未保存" text={draft.value?.text ?? text} segments={draft.segments} />
      <ReadOnlyList title={'服务器最新 · 第 ' + latest.revision + ' 版'} text={copyText(latest, text)} segments={latest.graph.spans} />
    </div>
    <div className="actions">
      <button onClick={() => choose(latest, true)}>在最新版上重做</button>
      <button className="quiet" onClick={adopt}>采用最新版</button>
    </div>
    <small>重做会保留本页区间供参考。采用最新版会放弃本页未保存的修改。</small>
  </>
}

function ReadOnlyList({ title, text, segments }: { title: string; text: string; segments: Segment[] }) {
  return <div className="version-list">
    <strong>{title}</strong>
    <details><summary>核对正文</summary><div className="reading">{text}</div></details>
    {!segments.length && <small>暂无区间</small>}
    {segments.map(item => <div key={item.id}>
      <small>[{item.start}, {item.end}) {item.label}</small>{text.slice(item.start, item.end)}
    </div>)}
  </div>
}
