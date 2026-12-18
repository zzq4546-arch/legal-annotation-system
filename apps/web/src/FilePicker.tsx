import { fullMotion } from './preferences'
import { forwardRef, useLayoutEffect, useImperativeHandle, useRef, useState, type DragEvent } from 'react'
import { Icon } from './Studio'
import { fileTypeLabel, validateFiles, type FilePolicy } from './fileRules'
import './upload.css'

export type FilePickerHandle = { focus: () => void }
type Props = {
  name: string
  label: string
  policy: FilePolicy
  value: File[]
  onChange: (files: File[]) => void
  multiple?: boolean
  disabled?: boolean
  error?: string
  buttonLabel?: string
  onClearError?: () => void
}

function syncInput(input: HTMLInputElement | null, files: File[]) {
  if (!input) return
  const transfer = new DataTransfer()
  files.forEach(file => transfer.items.add(file))
  input.files = transfer.files
  if (!files.length) input.value = ''
}

function formatSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return (bytes / 1024 / 1024).toFixed(1) + ' MB'
}

function pickLabel(custom: string | undefined, count: number, multiple: boolean) {
  if (custom) return custom
  if (!count) return '选择文件'
  return multiple ? '继续添加' : '重新选择'
}

function candidateFiles(current: File[], incoming: File[], multiple: boolean) {
  return multiple ? [...current, ...incoming] : incoming.slice(0, 1)
}

function blurAfterPick(input: HTMLInputElement | null, fromInput: boolean, multiple: boolean) {
  if (fromInput && !multiple) input?.blur()
}

function ErrorLine({ id, message }: { id: string; message: string }) {
  if (!message) return null
  return <div className="file-error" id={id} role="alert">{message}</div>
}

function FileListHeader({ files, multiple, disabled, onClear }: {
  files: File[]; multiple: boolean; disabled: boolean; onClear: () => void
}) {
  if (!multiple) return null
  const total = files.reduce((sum, file) => sum + file.size, 0)
  return <div className="file-list-head">
    <small>已选 {files.length} 份 · {formatSize(total)}</small>
    <button type="button" className="text-button" disabled={disabled} onClick={onClear}>清空</button>
  </div>
}

// 在删除前记住剩余行的可见位置。删除即生效，不等待动画，不保留旧文件或索引。
function useFileShift(files: File[]) {
  const positions = useRef(new Map<Element, number>())
  useLayoutEffect(() => {
    const moves = Array.from(positions.current, ([row, top]) => ({
      row, offset: top - row.getBoundingClientRect().top,
    }))
    positions.current.clear()
    for (const { row, offset } of moves) {
      if (row.isConnected && offset) row.animate(
        [{ transform: 'translateY(' + offset + 'px)' }, { transform: 'none' }],
        { duration: 150, easing: 'ease-out' },
      )
    }
  }, [files])
  return (button: HTMLButtonElement) => {
    if (!fullMotion()) return
    const list = button.closest('ul')
    list?.querySelectorAll('li').forEach(row => positions.current.set(row, row.getBoundingClientRect().top))
  }
}

function FileList({ files, disabled, multiple, onRemove, onClear }: {
  files: File[]; disabled: boolean; multiple: boolean; onRemove: (index: number) => void; onClear: () => void
}) {
  const remember = useFileShift(files)
  if (!files.length) return null
  return <>
    <FileListHeader files={files} multiple={multiple} disabled={disabled} onClear={onClear}/>
    <ul className="file-list" aria-label="已选文件">
    {files.map((file, index) => <li key={file.name + ':' + file.size + ':' + file.lastModified}
      className="file-row">
      <span className="file-kind" data-kind={fileTypeLabel(file)}>{fileTypeLabel(file)}</span>
      <span className="file-meta">
        <span className="file-name" title={file.name}>{file.name}</span>
        <small>{formatSize(file.size)}</small>
      </span>
      <button type="button" className="file-remove" aria-label={'移除 ' + file.name} title="移除"
        disabled={disabled} onClick={event => { remember(event.currentTarget); onRemove(index) }}><Icon name="关闭" size={15}/></button>
    </li>)}
    </ul>
  </>
}

export const FilePicker = forwardRef<FilePickerHandle, Props>(function FilePicker(props, ref) {
  const { name, label, policy, value, onChange, multiple = false, disabled = false, error = '',
    buttonLabel, onClearError } = props
  const input = useRef<HTMLInputElement>(null)
  const drop = useRef<HTMLButtonElement>(null)
  const [localError, setLocalError] = useState('')
  const [dragging, setDragging] = useState(false)
  const generation = useRef(0)
  const shownError = error || localError
  const id = 'file-picker-' + name
  const errorId = id + '-error'
  const actionLabel = pickLabel(buttonLabel, value.length, multiple)
  const accept = policy.kinds.map(kind => '.' + kind.ext).join(',')

  useImperativeHandle(ref, () => ({ focus: () => drop.current?.focus() }), [])
  useLayoutEffect(() => { syncInput(input.current, value) }, [value])

  function report(message: string) {
    onClearError?.()
    setLocalError(message)
    syncInput(input.current, value)
  }

  function commit(files: File[]) {
    setLocalError('')
    onClearError?.()
    onChange(files)
  }

  async function acceptFiles(incoming: File[], fromInput: boolean) {
    if (disabled) return
    if (!incoming.length) return
    const ticket = ++generation.current
    const result = await validateFiles(candidateFiles(value, incoming, multiple), policy)
    if (ticket !== generation.current) return
    if (result.error) return report(result.error)
    commit(result.files)
    blurAfterPick(input.current, fromInput, multiple)
  }

  function changed() {
    const incoming = Array.from(input.current?.files ?? [])
    if (!incoming.length) return syncInput(input.current, value)
    void acceptFiles(incoming, true)
  }

  function dropped(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault()
    setDragging(false)
    void acceptFiles(Array.from(event.dataTransfer.files), false)
  }

  function dragLeave(event: DragEvent<HTMLButtonElement>) {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
    setDragging(false)
  }

  function remove(index: number) {
    generation.current += 1
    setLocalError('')
    onClearError?.()
    onChange(value.filter((_, current) => current !== index))
  }

  function clearAll() {
    generation.current += 1
    setLocalError('')
    onClearError?.()
    onChange([])
  }

  return <div className="file-picker" data-dragging={dragging}>
    <input ref={input} className="file-input" type="file" name={name} accept={accept} multiple={multiple}
      aria-label={label} tabIndex={-1} disabled={disabled} onChange={changed}/>
    <button ref={drop} type="button" className="file-drop" disabled={disabled} aria-invalid={!!shownError}
      aria-describedby={errorId} onClick={() => input.current?.click()} onDragEnter={event => { event.preventDefault(); setDragging(true) }}
      onDragOver={event => event.preventDefault()} onDragLeave={dragLeave} onDrop={dropped}>
      <span className="file-drop-icon"><Icon name="上传" size={21}/></span>
      <span>{actionLabel}</span>
    </button>
    <FileList files={value} disabled={disabled} multiple={multiple} onRemove={remove} onClear={clearAll}/>
    <ErrorLine id={errorId} message={shownError}/>
  </div>
})
