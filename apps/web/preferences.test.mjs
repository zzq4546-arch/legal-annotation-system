import assert from 'node:assert/strict'
import test from 'node:test'
import { applyPreferences, DEFAULT_PREFERENCES, loadPreferences, normalizePreferences, savePreferences, storageKey } from './src/preferences.ts'

function memoryStorage(initial = {}) {
  const data = { ...initial }
  return {
    data,
    getItem: key => Object.hasOwn(data, key) ? data[key] : null,
    setItem: (key, value) => { data[key] = value },
  }
}

test('偏好结构带版本并在损坏或越界时安全回退', () => {
  assert.deepEqual(normalizePreferences(null), DEFAULT_PREFERENCES)
  assert.deepEqual(normalizePreferences({ version: 0, navigation: 'topbar' }), DEFAULT_PREFERENCES)
  assert.deepEqual(normalizePreferences({ version: 1, navigation: 'floating', density: 'huge', readingSize: 99, readingLineHeight: 9 }),
    { ...DEFAULT_PREFERENCES })
  const valid = { ...DEFAULT_PREFERENCES, navigation: 'topbar', sidebarCollapsed: true, density: 'compact', motion: 'off',
    uiSize: 'large', sidebarWidth: 'wide', readingFont: 'kai', readingSize: 22, readingLineHeight: 2.3 }
  assert.deepEqual(normalizePreferences(valid), valid)
  assert.equal(normalizePreferences({ version: 1, sidebarCollapsed: 'yes' }).sidebarCollapsed, false)
  const migrated = normalizePreferences({ version: 1, navigation: 'topbar', readingFont: 'kai', theme: 'ignored' })
  assert.equal(migrated.version, 2)
  assert.equal(migrated.navigation, 'topbar')
  assert.equal(migrated.readingFont, 'kai')
  assert.equal(migrated.theme, 'light')
  assert.equal(normalizePreferences({ ...DEFAULT_PREFERENCES, theme: 'dark' }).theme, 'dark')
  assert.equal(normalizePreferences({ ...DEFAULT_PREFERENCES, theme: 'sepia' }).theme, 'light')
})

test('本地存储按账号隔离、可清除，异常 JSON 或禁用存储时不影响使用', () => {
  assert.notEqual(storageKey('user-a'), storageKey('user-b'))
  assert.equal(storageKey('用户 A'), 'legal-annotation.preferences.%E7%94%A8%E6%88%B7%20A')
  const storage = memoryStorage({ [storageKey('alice')]: '{broken' })
  globalThis.window = { localStorage: storage }
  assert.deepEqual(loadPreferences('alice'), DEFAULT_PREFERENCES)
  const changed = { ...DEFAULT_PREFERENCES, navigation: 'topbar', readingFont: 'kai', readingSize: 20, readingLineHeight: 2.1 }
  savePreferences('alice', changed)
  assert.deepEqual(loadPreferences('alice'), changed)
  assert.deepEqual(loadPreferences('bob'), DEFAULT_PREFERENCES)
  globalThis.window = { localStorage: { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } } }
  assert.doesNotThrow(() => savePreferences('alice', changed))
  assert.deepEqual(loadPreferences('alice'), DEFAULT_PREFERENCES)
})

test('应用偏好只写入界面属性和阅读排版变量，不存放业务内容', () => {
  const style = new Map()
  globalThis.document = { documentElement: { dataset: {}, style: { setProperty: (key, value) => style.set(key, value) } } }
  const prefs = { ...DEFAULT_PREFERENCES, navigation: 'topbar', density: 'compact', motion: 'off', uiSize: 'large',
    sidebarWidth: 'narrow', readingFont: 'kai', readingSize: 20, readingLineHeight: 2.1 }
  applyPreferences(prefs)
  assert.deepEqual(globalThis.document.documentElement.dataset,
    { theme: 'light', navigation: 'topbar', density: 'compact', motion: 'off', uiSize: 'large', readingFont: 'kai' })
  assert.equal(style.get('--reading-size'), '20px')
  assert.equal(style.get('--reading-line-height'), '2.1')
  assert.equal(style.get('--rail-width'), '188px')
})
