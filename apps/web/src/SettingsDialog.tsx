import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from './Studio'
import { usePreferences } from './PreferencesProvider'
import { DEFAULT_PREFERENCES, DENSITY_OPTIONS, MOTION_OPTIONS, NAVIGATION_OPTIONS, THEME_OPTIONS,
  READING_FONT_OPTIONS, READING_LINE_HEIGHT_OPTIONS, READING_SIZE_OPTIONS,
  SIDEBAR_STATE_OPTIONS, SIDEBAR_WIDTH_OPTIONS, UI_SIZE_OPTIONS,
  type Preferences } from './preferences'
import './settings.css'

export type SettingsTab = 'general' | 'appearance' | 'editor' | 'shortcuts'
type Props = { layer: React.RefObject<HTMLDivElement | null>; initialTab: SettingsTab | null; onClose: () => void }
type Update = (patch: Partial<Preferences>) => void
type Option<T> = { value: T; label: string }

const TABS: { id: SettingsTab; label: string; icon: string }[] = [
  { id: 'general', label: '常规', icon: '常规' },
  { id: 'appearance', label: '外观', icon: '外观' },
  { id: 'editor', label: '编辑器', icon: '编辑器' },
  { id: 'shortcuts', label: '快捷键', icon: '键盘' },
]
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
const SHORTCUTS = [
  { keys: ['Ctrl', 'K'], label: '快速切换功能' },
  { keys: ['Ctrl', ','], label: '打开设置' },
  { keys: ['Ctrl', 'S'], label: '保存当前草稿（在可编辑工作台中）' },
  { keys: ['Esc'], label: '关闭当前弹窗、菜单或导航抽屉' },
  { keys: ['Enter'], label: '打开快速切换中选中的功能' },
  { keys: ['↑', '↓'], label: '在快速切换中移动选择' },
  { keys: ['←', '↑', '→', '↓'], label: '移动论证图中选中的图元' },
]

function focusable(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE))
}

function focusEdge(event: KeyboardEvent<HTMLDivElement>, items: HTMLElement[]) {
  if (!items.length) return false
  const edge = event.shiftKey ? items[0] : items[items.length - 1]
  if (document.activeElement !== edge) return false
  const target = event.shiftKey ? items[items.length - 1] : items[0]
  target.focus()
  return true
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>, container: HTMLElement | null) {
  if (event.key !== 'Tab' || !container) return
  if (focusEdge(event, focusable(container))) event.preventDefault()
}

function Segmented<T extends string | number | boolean>({ label, value, options, onChange, disabled = false }: {
  label: string; value: T; options: Option<T>[]; onChange: (value: T) => void; disabled?: boolean
}) {
  return <div className="segmented" role="radiogroup" aria-label={label}>
    {options.map(option => <button key={String(option.value)} type="button" role="radio"
      aria-checked={value === option.value} disabled={disabled} onClick={() => onChange(option.value)}>
      {option.label}
    </button>)}
  </div>
}

function SettingRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="setting-row"><div className="setting-label">{label}</div><div className="setting-control">{children}</div></div>
}

function LayoutThumb({ type }: { type: 'sidebar' | 'topbar' }) {
  return <span className="layout-thumb" data-type={type} aria-hidden="true">
    {type === 'sidebar' ? <><i className="thumb-rail"/><span><i/><i/><i/></span></>
      : <><i className="thumb-top"/><span><i/><i/><i/></span></>}
  </span>
}

function LayoutPicker({ value, onChange }: { value: Preferences['navigation']; onChange: (value: Preferences['navigation']) => void }) {
  return <div className="layout-picker" role="radiogroup" aria-label="导航布局">
    {NAVIGATION_OPTIONS.map(option => <button key={option.value} type="button" role="radio"
      aria-checked={value === option.value} onClick={() => onChange(option.value)}>
      <LayoutThumb type={option.value}/>
      <span>{option.label}</span>
    </button>)}
  </div>
}

function GeneralSettings({ preferences, update, reset }: { preferences: Preferences; update: Update; reset: () => void }) {
  const topbar = preferences.navigation === 'topbar'
  return <>
    <SettingRow label="导航布局">
      <LayoutPicker value={preferences.navigation} onChange={navigation => update({ navigation })}/>
    </SettingRow>
    <SettingRow label="侧边栏状态">
      <Segmented label="侧边栏状态" value={preferences.sidebarCollapsed}
        options={SIDEBAR_STATE_OPTIONS} disabled={topbar}
        onChange={sidebarCollapsed => update({ sidebarCollapsed })}/>
    </SettingRow>
    <SettingRow label="界面密度">
      <Segmented label="界面密度" value={preferences.density} options={DENSITY_OPTIONS}
        onChange={density => update({ density })}/>
    </SettingRow>
    <SettingRow label="动画效果">
      <Segmented label="动画效果" value={preferences.motion} options={MOTION_OPTIONS}
        onChange={motion => update({ motion })}/>
    </SettingRow>
    <div className="settings-actions">
      <button type="button" className="text-button" onClick={reset}><Icon name="重置" size={16}/>恢复默认设置</button>
    </div>
  </>
}

function AppearanceSettings({ preferences, update }: { preferences: Preferences; update: Update }) {
  function restore() {
    update({ theme: DEFAULT_PREFERENCES.theme, uiSize: DEFAULT_PREFERENCES.uiSize, sidebarWidth: DEFAULT_PREFERENCES.sidebarWidth })
  }
  return <>
    <SettingRow label="主题模式">
      <Segmented label="主题模式" value={preferences.theme} options={THEME_OPTIONS}
        onChange={theme => update({ theme })}/>
    </SettingRow>
    <div className="settings-type-preview"><span>法律论证研究</span><small>界面文字预览</small></div>
    <SettingRow label="界面字号">
      <Segmented label="界面字号" value={preferences.uiSize} options={UI_SIZE_OPTIONS}
        onChange={uiSize => update({ uiSize })}/>
    </SettingRow>
    <SettingRow label="侧边栏宽度">
      <Segmented label="侧边栏宽度" value={preferences.sidebarWidth} options={SIDEBAR_WIDTH_OPTIONS}
        onChange={sidebarWidth => update({ sidebarWidth })}/>
    </SettingRow>
    <div className="settings-actions">
      <button type="button" className="text-button" onClick={restore}><Icon name="重置" size={16}/>恢复默认外观</button>
    </div>
  </>
}

function ReadingFontPicker({ value, onChange }: { value: Preferences['readingFont']; onChange: (value: Preferences['readingFont']) => void }) {
  return <div className="font-picker" role="radiogroup" aria-label="阅读字体">
    {READING_FONT_OPTIONS.map(option => <button key={option.value} type="button" role="radio"
      data-font={option.value} aria-checked={value === option.value} onClick={() => onChange(option.value)}>
      {option.label}
    </button>)}
  </div>
}

function EditorSettings({ preferences, update }: { preferences: Preferences; update: Update }) {
  function restore() {
    update({
      readingFont: DEFAULT_PREFERENCES.readingFont,
      readingSize: DEFAULT_PREFERENCES.readingSize,
      readingLineHeight: DEFAULT_PREFERENCES.readingLineHeight,
    })
  }
  return <>
    <SettingRow label="正文字号">
      <Segmented label="正文字号" value={preferences.readingSize} options={READING_SIZE_OPTIONS}
        onChange={readingSize => update({ readingSize })}/>
    </SettingRow>
    <SettingRow label="正文行距">
      <Segmented label="正文行距" value={preferences.readingLineHeight} options={READING_LINE_HEIGHT_OPTIONS}
        onChange={readingLineHeight => update({ readingLineHeight })}/>
    </SettingRow>
    <SettingRow label="阅读字体">
      <ReadingFontPicker value={preferences.readingFont} onChange={readingFont => update({ readingFont })}/>
    </SettingRow>
    <div className="settings-reading-preview">本院认为，原告已履行义务。被告应当依照约定承担相应责任。</div>
    <div className="settings-actions">
      <button type="button" className="text-button" onClick={restore}><Icon name="重置" size={16}/>恢复默认编辑器设置</button>
    </div>
  </>
}

function ShortcutSettings() {
  return <ul className="shortcut-list">
    {SHORTCUTS.map(item => <li key={item.label}>
      <span>{item.label}</span>
      <span className="shortcut-keys">{item.keys.map(key => <kbd key={key}>{key}</kbd>)}</span>
    </li>)}
  </ul>
}

function Content({ tab, preferences, update, reset }: {
  tab: SettingsTab; preferences: Preferences; update: Update; reset: () => void
}) {
  if (tab === 'general') return <GeneralSettings preferences={preferences} update={update} reset={reset}/>
  if (tab === 'appearance') return <AppearanceSettings preferences={preferences} update={update}/>
  if (tab === 'editor') return <EditorSettings preferences={preferences} update={update}/>
  return <ShortcutSettings/>
}

function TabButton({ item, selected, onSelect }: { item: typeof TABS[number]; selected: boolean; onSelect: () => void }) {
  return <button type="button" role="tab" id={'settings-tab-' + item.id} aria-selected={selected}
    aria-controls={'settings-panel-' + item.id} tabIndex={selected ? 0 : -1} onClick={onSelect}>
    <Icon name={item.icon} size={17}/><span>{item.label}</span>
  </button>
}

export function SettingsDialog({ layer, initialTab, onClose }: Props) {
  const [tab, setTab] = useState<SettingsTab>(initialTab ?? 'general')
  const dialog = useRef<HTMLDivElement>(null)
  const { preferences, update, reset } = usePreferences()

  useEffect(() => {
    if (!initialTab) return
    setTab(initialTab)
    const panel = dialog.current
    const selected = panel?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    selected?.focus({ preventScroll: true })
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = overflow
    }
  }, [initialTab])

  function key(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    moveFocus(event, dialog.current)
  }

  function backdrop(event: MouseEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget) onClose()
  }

  const current = TABS.find(item => item.id === tab) ?? TABS[0]
  return createPortal(<div ref={layer} inert={!initialTab} aria-hidden={!initialTab} className="settings-backdrop" onMouseDown={backdrop}>
    <div className="settings-dialog" ref={dialog} role="dialog" aria-modal="true" aria-labelledby="settings-title" onKeyDown={key}>
      <header className="settings-head">
        <div><h2 id="settings-title">设置</h2><span>偏好会保存在这台电脑上</span></div>
        <button type="button" className="settings-close" aria-label="关闭设置" onClick={onClose}><Icon name="关闭" size={19}/></button>
      </header>
      <div className="settings-body">
        <div className="settings-tabs" role="tablist" aria-label="设置分类" aria-orientation="vertical">
          {TABS.map(item => <TabButton key={item.id} item={item} selected={tab === item.id} onSelect={() => setTab(item.id)}/>)}
        </div>
        <div className="settings-content" key={tab} id={'settings-panel-' + tab} role="tabpanel"
          aria-labelledby={'settings-tab-' + tab} tabIndex={-1}>
          <h3>{current.label}</h3>
          <Content tab={tab} preferences={preferences} update={update} reset={reset}/>
        </div>
      </div>
    </div>
  </div>, document.body)
}
