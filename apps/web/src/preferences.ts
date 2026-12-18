export type NavigationLayout = 'sidebar' | 'topbar'
export type Density = 'compact' | 'standard' | 'comfortable'
export type MotionLevel = 'full' | 'reduced' | 'off'
export type UiSize = 'small' | 'standard' | 'large'
export type SidebarWidth = 'narrow' | 'standard' | 'wide'
export type ReadingFont = 'system' | 'sans' | 'serif' | 'kai'
export type ThemeMode = 'light' | 'dark' | 'system'

export type Preferences = {
  version: number
  navigation: NavigationLayout
  sidebarCollapsed: boolean
  density: Density
  motion: MotionLevel
  uiSize: UiSize
  sidebarWidth: SidebarWidth
  readingFont: ReadingFont
  readingSize: number
  readingLineHeight: number
  theme: ThemeMode
}

export const PREFERENCE_VERSION = 2
export const PREFERENCE_PREFIX = 'legal-annotation.preferences.'
export const DEFAULT_PREFERENCES: Preferences = {
  version: PREFERENCE_VERSION,
  navigation: 'sidebar',
  sidebarCollapsed: false,
  density: 'standard',
  motion: 'full',
  uiSize: 'standard',
  sidebarWidth: 'standard',
  readingFont: 'serif',
  readingSize: 18,
  readingLineHeight: 1.9,
  theme: 'light',
}

type Option<T> = { value: T; label: string }
export const NAVIGATION_OPTIONS: Option<NavigationLayout>[] = [
  { value: 'sidebar', label: '侧边栏' }, { value: 'topbar', label: '顶部导航' },
]
export const SIDEBAR_STATE_OPTIONS: Option<boolean>[] = [
  { value: false, label: '展开' }, { value: true, label: '折叠' },
]
export const DENSITY_OPTIONS: Option<Density>[] = [
  { value: 'compact', label: '紧凑' }, { value: 'standard', label: '标准' }, { value: 'comfortable', label: '宽松' },
]
export const MOTION_OPTIONS: Option<MotionLevel>[] = [
  { value: 'full', label: '开启' }, { value: 'reduced', label: '减少' }, { value: 'off', label: '关闭' },
]
export const UI_SIZE_OPTIONS: Option<UiSize>[] = [
  { value: 'small', label: '小' }, { value: 'standard', label: '标准' }, { value: 'large', label: '大' },
]
export const SIDEBAR_WIDTH_OPTIONS: Option<SidebarWidth>[] = [
  { value: 'narrow', label: '窄' }, { value: 'standard', label: '标准' }, { value: 'wide', label: '宽' },
]
export const THEME_OPTIONS: Option<ThemeMode>[] = [
  { value: 'light', label: '浅色' }, { value: 'dark', label: '深色' }, { value: 'system', label: '跟随系统' },
]
export const READING_FONT_OPTIONS: Option<ReadingFont>[] = [
  { value: 'system', label: '系统默认' }, { value: 'sans', label: '黑体' },
  { value: 'serif', label: '宋体' }, { value: 'kai', label: '楷体' },
]
export const READING_SIZE_OPTIONS: Option<number>[] = [
  { value: 17, label: '小' }, { value: 18, label: '标准' }, { value: 20, label: '大' }, { value: 22, label: '特大' },
]
export const READING_LINE_HEIGHT_OPTIONS: Option<number>[] = [
  { value: 1.7, label: '紧凑' }, { value: 1.9, label: '标准' }, { value: 2.1, label: '宽松' }, { value: 2.3, label: '超宽' },
]
export const SIDEBAR_WIDTHS: Record<SidebarWidth, number> = { narrow: 188, standard: 204, wide: 220 }

export function storageKey(userId: string) {
  return PREFERENCE_PREFIX + encodeURIComponent(userId)
}

function pick<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? value as T : fallback
}

function pickBoolean(value: unknown, fallback: boolean) {
  return typeof value === 'boolean' ? value : fallback
}

export function normalizePreferences(input: unknown): Preferences {
  if (!input || typeof input !== 'object') return { ...DEFAULT_PREFERENCES }
  const raw = input as Partial<Preferences>
  if (raw.version !== PREFERENCE_VERSION && raw.version !== 1) return { ...DEFAULT_PREFERENCES }
  return {
    version: PREFERENCE_VERSION,
    navigation: pick(raw.navigation, ['sidebar', 'topbar'], DEFAULT_PREFERENCES.navigation),
    sidebarCollapsed: pickBoolean(raw.sidebarCollapsed, DEFAULT_PREFERENCES.sidebarCollapsed),
    density: pick(raw.density, ['compact', 'standard', 'comfortable'], DEFAULT_PREFERENCES.density),
    motion: pick(raw.motion, ['full', 'reduced', 'off'], DEFAULT_PREFERENCES.motion),
    uiSize: pick(raw.uiSize, ['small', 'standard', 'large'], DEFAULT_PREFERENCES.uiSize),
    sidebarWidth: pick(raw.sidebarWidth, ['narrow', 'standard', 'wide'], DEFAULT_PREFERENCES.sidebarWidth),
    readingFont: pick(raw.readingFont, ['system', 'sans', 'serif', 'kai'], DEFAULT_PREFERENCES.readingFont),
    readingSize: pick(raw.readingSize, READING_SIZE_OPTIONS.map(item => item.value), DEFAULT_PREFERENCES.readingSize),
    readingLineHeight: pick(raw.readingLineHeight, READING_LINE_HEIGHT_OPTIONS.map(item => item.value), DEFAULT_PREFERENCES.readingLineHeight),
    theme: pick(raw.theme, ['light', 'dark', 'system'], DEFAULT_PREFERENCES.theme),
  }
}

export function loadPreferences(userId: string): Preferences {
  try {
    const raw = window.localStorage.getItem(storageKey(userId))
    if (!raw) return { ...DEFAULT_PREFERENCES }
    return normalizePreferences(JSON.parse(raw) as unknown)
  } catch {
    return { ...DEFAULT_PREFERENCES }
  }
}

export function savePreferences(userId: string, preferences: Preferences) {
  try {
    window.localStorage.setItem(storageKey(userId), JSON.stringify(preferences))
  } catch {
    // 浏览器禁用本地存储或空间不足时保留当前页面的内存设置。
  }
}

function systemPrefersDark() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function resolveTheme(theme: ThemeMode) {
  if (theme === 'system') return systemPrefersDark() ? 'dark' : 'light'
  return theme
}

export function applyPreferences(preferences: Preferences) {
  const root = document.documentElement
  const theme = resolveTheme(preferences.theme)
  root.dataset.theme = theme
  root.style.colorScheme = theme
  root.dataset.navigation = preferences.navigation
  root.dataset.density = preferences.density
  root.dataset.motion = preferences.motion
  root.dataset.uiSize = preferences.uiSize
  root.dataset.readingFont = preferences.readingFont
  root.style.setProperty('--reading-size', preferences.readingSize + 'px')
  root.style.setProperty('--reading-line-height', String(preferences.readingLineHeight))
  root.style.setProperty('--rail-width', SIDEBAR_WIDTHS[preferences.sidebarWidth] + 'px')
}

export function fullMotion() {
  return document.documentElement.dataset.motion === 'full' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}
