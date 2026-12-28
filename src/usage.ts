import { prices, type Override } from './pricing.ts'

export type Row = {
  timestamp: string
  tool: string
  model: string
  input: number
  output: number
  cached: number
  cacheWrite?: number
  cacheWrite1h?: number
  reasoning: number
  session: string
}

type Summary = { count: number; tokens: number; tools: string[]; skipped: number }
export type Source = Summary & { tool: string; files: number; warnings: string[] }
export type ImportInfo = Summary & { id: string; filename: string; duplicates: number }
export type Preview = ImportInfo & { overlap: string[] }
export type Snapshot = {
  records: Row[]
  sources: Source[]
  imports: (ImportInfo & { added: number })[]
  warnings: string[]
  scanned: number
}

declare global {
  interface Window {
    tokenflow: {
      scan(): Promise<string>
      preview(): Promise<Preview | { error: string } | null>
      commit(id: string): Promise<void>
      remove(id: string): Promise<void>
      save(type: string, text: string): Promise<boolean>
      setTheme(theme: 'dark' | 'light'): Promise<boolean>
      getRates(): Promise<unknown>
      saveRates(rates: unknown[]): Promise<void>
    }
  }
}

export const number = (n: number) => n.toLocaleString('en-US')
export const pct = (n: number, d: number) => {
  if (!d) return '—'
  if (n === d) return '100%'
  if (!n) return '0%'
  const v = n / d * 100
  if (v < .01) return '<0.01%'
  if (v > 99.99) return '>99.99%'
  return Number(v.toFixed(v < 1 || v > 99 ? 2 : 1)) + '%'
}
export function compact(n: number) {
  for (const [size, unit] of [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']] as const) {
    if (n >= size * 0.999995) return Number((n / size).toFixed(2)) + unit
  }
  return number(n)
}
export const shortDate = (time: number) => new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
export const fullDate = (time: number) => new Date(time).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
export function dateSpan(first: number, last: number, compact = false) {
  if (midnight(first) === midnight(last)) return fullDate(first)
  const format = compact && new Date(first).getFullYear() === new Date(last).getFullYear() ? shortDate : fullDate
  return format(first) + ' – ' + format(last)
}
export const localDate = (time: number) => {
  const date = new Date(time)
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-')
}
export function midnight(time: number, shift = 0) {
  const d = new Date(time)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + shift)
  return d.getTime()
}

export const timeframes = ['Today', 'This week', 'This month', '3 months', 'This year'] as const
export type Range = { label: typeof timeframes[number] | 'All time' | 'Custom'; from?: string; to?: string }
export function bounds(range: Range, now: number) {
  const date = new Date(now)
  const year = date.getFullYear(), month = date.getMonth()
  let start: number
  switch (range.label) {
    case 'Today': start = midnight(now); break
    case 'This week': start = midnight(now, -date.getDay()); break
    case 'This month': start = +new Date(year, month, 1); break
    case '3 months': start = +new Date(year, month - 2, 1); break
    case 'This year': start = +new Date(year, 0, 1); break
    case 'All time': return { start: -Infinity, end: Infinity }
    case 'Custom': return {
      start: Date.parse(range.from + 'T00:00:00'),
      end: midnight(Date.parse(range.to + 'T00:00:00'), 1),
    }
  }
  return { start, end: midnight(now, 1) }
}

export type Event = Row & { time: number }
export function events(rows: Row[]): Event[] {
  return rows.map(row => ({ ...row, time: Date.parse(row.timestamp) })).sort((a,b) => b.time - a.time)
}
export function filterRows(data: Event[], range: Range, tool: string, now: number) {
  const { start, end } = bounds(range, now)
  return data.filter(r => r.time >= start && r.time < end && (!tool || tool === r.tool))
}
export function aggregate(rows: Event[]) {
  const sessions = new Set<string>()
  let input = 0, output = 0, cached = 0, reasoning = 0
  for (const r of rows) {
    input += r.input
    output += r.output
    cached += r.cached
    reasoning += r.reasoning
    if (r.session) sessions.add(r.tool + '\0' + r.session)
  }
  return { input, output, cached, reasoning, total: input + output, sessions: sessions.size, count: rows.length }
}
export function groups(rows: Event[], key: 'tool' | 'model') {
  const items = new Map<string, Event[]>()
  for (const row of rows) {
    const group = row[key]
    if (!items.has(group)) items.set(group, [])
    items.get(group)!.push(row)
  }
  return [...items].map(([name, list]) => ({
    name, ...aggregate(list), tools: [...new Set(list.map(r => r.tool))],
  })).sort((a,b) => b.total - a.total)
}

const HOUR = 3_600_000
const intervals = {
  'Today': '10 minutes',
  'This week': 'hour',
  'This month': 'day',
  '3 months': 'week',
  'This year': 'month',
} as const

const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })
const hour = new Intl.DateTimeFormat('en-US', { hour: 'numeric' })
const monthName = new Intl.DateTimeFormat('en-US', { month: 'short' })

// Rows are filtered to the selected range and sorted newest first.
export function series(rows: Event[], range: Range, now: number, overrides: Override[] = []) {
  const { start, end } = bounds(range, now)
  const latest = rows[0]?.time ?? now
  const first = start === -Infinity ? midnight(rows.at(-1)?.time ?? now) : start
  const finish = end === Infinity ? latest
    : end === midnight(now, 1) ? Math.max(now, latest) : end - 1
  const days = Math.round((midnight(finish) - first) / (24 * HOUR)) + 1
  const interval = range.label === 'Custom' || range.label === 'All time'
    ? days === 1 ? 'hour' : days <= 92 ? 'day' : days < 400 ? 'week' : 'custom'
    : intervals[range.label]
  const step = interval === '10 minutes' ? 10 * 60_000 : interval === 'hour' ? HOUR : 0
  const dates: number[] = []
  if (step) {
    // Elapsed time keeps both occurrences of a repeated hour in the fall.
    for (let time = first; time <= finish; time += step) dates.push(time)
  } else if (interval === 'month') {
    const date = new Date(finish)
    for (let month = 0; month <= date.getMonth(); month++) {
      dates.push(+new Date(date.getFullYear(), month, 1))
    }
  } else if (range.label === '3 months') {
    // Keep the partial week at the start, then begin each week on Sunday.
    dates.push(first)
    for (let day = 7 - new Date(first).getDay(); day < days; day += 7) dates.push(midnight(first, day))
  } else {
    const stride = interval === 'day' ? 1 : interval === 'week' ? 7 : Math.ceil(days / 52)
    for (let day = 0; day < days; day += stride) dates.push(midnight(first, day))
  }
  const lastEnd = step ? Math.min(dates.at(-1)! + step, midnight(finish, 1)) : midnight(finish, 1)
  const bins = dates.map((time, i) => ({
    time, until: dates[i+1] ?? lastEnd,
    label: interval === '10 minutes' ? clock.format(time)
      : interval === 'hour' ? hour.format(time)
      : interval === 'month' ? monthName.format(time) : shortDate(time),
    total: 0, input: 0, output: 0, cached: 0, cost: 0, missing: 0,
  }))
  let i = bins.length - 1
  const costs = prices(rows, overrides, (r, usd) => {
    while (i >= 0 && bins[i].time > r.time) i--
    if (i < 0 || r.time >= bins[i].until) return
    const item = bins[i]
    item.input += r.input
    item.output += r.output
    item.cached += r.cached
    item.total += r.input + r.output
    if (usd === null) item.missing += r.input + r.output
    else item.cost += usd
  })
  return { bins, interval, costs } as const
}

export const template = 'timestamp,tool,model,input,output,cached,reasoning,session,cacheWrite,cacheWrite1h'
export function csv(rows: (string | number)[][]) {
  return rows.map(row => row.map(value => {
    const text = String(value)
    const safe = /^[\s]*[=+\-@\t\r]/.test(text) ? "'" + text : text
    return /[",\r\n]/.test(safe) ? '"' + safe.replaceAll('"','""') + '"' : safe
  }).join(',')).join('\r\n')
}
export function exportActivity(rows: Event[]) {
  return template + '\r\n' + csv(rows.map(r => [r.timestamp, r.tool, r.model, r.input, r.output, r.cached, r.reasoning, r.session, r.cacheWrite ?? 0, r.cacheWrite1h ?? 0]))
}
