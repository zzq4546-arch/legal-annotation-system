import { useEffect, useState } from 'react'
import { api, message } from './projectApi'

export type Question = {
  id: string; title: string; topic: string; material: string; prompt: string
  a: string; b: string; correct: number | null; explanation: string | null; follow_up: string | null
}
export type Lesson = { id: string; room: string; question: Question; choices: number[] }
export type Mark = { login: string; question: string; first: number | null; latest: number | null; attempts: number }
export type Report = { questions: Question[]; marks: Mark[] }

// 请求失败时清除原内容，避免退班或撤权后继续显示。组件在账号或班级变化时以 ID 重建。
export function useDrills<T>(project: string | null, path: string) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [version, bump] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    api<T>(project, path, { signal }).then(value => {
      if (!signal.aborted) { setData(value); setError('') }
    }).catch(e => {
      if (!signal.aborted) { setData(undefined); setError(message(e)) }
    })
    return () => controller.abort()
  }, [project, path, version])
  useEffect(() => {
    const refresh = () => bump(n => n + 1)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [])
  return { data, error, refresh: () => bump(n => n + 1) }
}

export const missed = (lesson: Lesson) => lesson.choices.some(x => x !== lesson.question.correct)
export const solved = (lesson: Lesson) => lesson.choices.at(-1) === lesson.question.correct
export const pending = (lesson: Lesson) => lesson.choices.length === 0
export const option = (q: Question, choice: number) => choice === 0 ? q.a : q.b
