import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { applyPreferences, DEFAULT_PREFERENCES, loadPreferences, normalizePreferences,
  savePreferences, type Preferences } from './preferences'

type PreferenceContextValue = {
  preferences: Preferences
  update: (patch: Partial<Preferences>) => void
  reset: () => void
}

const PreferenceContext = createContext<PreferenceContextValue | null>(null)

export function PreferencesProvider({ userId, children }: { userId: string; children: ReactNode }) {
  const [preferences, setPreferences] = useState(() => loadPreferences(userId))

  useLayoutEffect(() => {
    applyPreferences(preferences)
    if (preferences.theme !== 'system') return
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = () => applyPreferences(preferences)
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [preferences])

  useLayoutEffect(() => {
    savePreferences(userId, preferences)
  }, [userId, preferences])

  function update(patch: Partial<Preferences>) {
    setPreferences(previous => normalizePreferences({ ...previous, ...patch }))
  }

  function reset() {
    setPreferences({ ...DEFAULT_PREFERENCES })
  }

  return <PreferenceContext.Provider value={{ preferences, update, reset }}>{children}</PreferenceContext.Provider>
}

export function usePreferences() {
  const value = useContext(PreferenceContext)
  if (!value) throw new Error('usePreferences 只能在 PreferencesProvider 内使用')
  return value
}
