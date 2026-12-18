import type { Source, Span } from './segments'

const pairs: Record<string, string> = {
  '“': '”', '"': '"', '＂': '＂', '「': '」', '『': '』',
}

// 从说理范围的起点扫描，已有区间可能从引语中间开始。所有结果仍是全文 UTF-16 坐标。
function consumeQuote(stack: string[], token: string) {
  if (stack.at(-1) === token) stack.pop()
  else if (pairs[token]) stack.push(pairs[token])
  else return false
  return true
}

type Punctuation = { start: number; end: number; token: string }

function scan(source: Source, visit?: (mark: Punctuation) => void, end = source.reasoning_span.end) {
  const offset = source.reasoning_span.start
  const text = source.text.slice(offset, end)
  const stack: string[] = []
  let unpaired = false
  for (const match of text.matchAll(/[“”"＂「」『』]|[。；;]+|[，,]/gu)) {
    const token = match[0]
    if (/[“”"＂「」『』]/u.test(token)) {
      if (!consumeQuote(stack, token)) unpaired = true
    } else if (!stack.length) {
      const start = offset + match.index
      visit?.({ start, end: start + token.length, token })
    }
  }
  return { unpaired, open: stack.length }
}

// 指南 §2.3 先按句号、分号切。非论证成分可由标注员改用句号模式，系统不推断性质。
function sentenceEnd(token: string, onlyPeriod: boolean) {
  if (onlyPeriod) return token.includes('。')
  return /[。；;]/u.test(token)
}

function trimSpan(text: string, start: number, end: number) {
  const raw = text.slice(start, end)
  const first = raw.search(/[^\s\u001c-\u001f]/u)
  if (first < 0) return
  return { start: start + first, end: start + raw.trimEnd().length }
}

export type Suggestion = Span & { id: string; suggested: true }

// 两组区间都按位置递增。只推荐完整未标的句段，已有手工区间一律不替换、不截断。
export function suggest(source: Source, existing: Span[], onlyPeriod: boolean, capacity: number) {
  const items: Suggestion[] = []
  let skipped = 0
  let overflow = false
  let index = 0
  let start = source.reasoning_span.start

  function append(end: number) {
    const span = trimSpan(source.text, start, end)
    start = end
    if (!span) return
    while (existing[index]?.end <= span.start) index++
    if (existing[index]?.start < span.end) skipped++
    else if (items.length >= capacity) overflow = true
    else items.push({ ...span, id: 'hint-' + span.start, suggested: true })
  }

  const quotes = scan(source, mark => {
    if (sentenceEnd(mark.token, onlyPeriod)) append(mark.end)
  })
  append(source.reasoning_span.end)
  return { items, skipped, overflow, unbalanced: quotes.unpaired || quotes.open > 0 }
}

// 逗号只供逐项复核。过渡语后的逗号不列为快捷拆分点，语义与其余过渡语仍由人判断。
const transition = /(?:^|[：:]\s*)(本院认为|理由如下|因此|所以|因而|故|由此可见|据此|综上|综上来看|综上所述|综上所述可知|总之|但是|然而|另外|此外|同时|首先|其次|最后)$/u

export function commaHints(source: Source, item: Span) {
  const positions: number[] = []
  let start = item.start
  scan(source, mark => {
    if (mark.start < item.start) return
    const clause = source.text.slice(start, mark.start).trim()
    if (isCandidate(mark, clause, item)) positions.push(mark.end)
    start = mark.end
  }, item.end)
  return positions
}

function isCandidate(mark: Punctuation, clause: string, item: Span) {
  if (!/[，,]/u.test(mark.token) || mark.end >= item.end) return false
  return !!clause && !transition.test(clause)
}

// 人工输入可以偏离初切规则。对引语和过渡语主动提示，最终切分由标注员确认。
export function splitAdvice(source: Source, item: Span, at: number) {
  const quotes = scan(source, undefined, at)
  if (quotes.open) return '拆分点位于双引号内，指南建议保留完整引语。'
  const left = source.text.slice(item.start, at).trimEnd()
  const clause = left.slice(0, -1).split(/[。；;，,]/u).at(-1)?.trim()
  if (clause && /[，,：:]$/u.test(left) && transition.test(clause)) {
    return '拆分点紧跟过渡语，指南建议将过渡语与后文放在一起。'
  }
  return ''
}
