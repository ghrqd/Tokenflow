import test from 'node:test'
import assert from 'node:assert/strict'
import { aggregate, bounds, chartTime, csv, dateSpan, events, exportActivity, filterRows, groups, localDate, pct, selectUsage, series, summarizeUsage, timeframes } from '../src/usage.ts'
import { parseImport } from '../server/imports.mjs'

const now = +new Date('2026-12-27T14:10:00')
const all = { label: 'All time' }
const data = events(parseImport([
  'timestamp,tool,model,input,output,cached,reasoning,session',
  '2026-10-22,Codex,gpt-5.4,10,5,1,2,1',
  '2026-12-27T13:44,Claude Code,claude-sonnet-4-5,30,10,22,1,1',
  '2026-12-27T13:45,Claude Code,claude-opus-4-5,50,10,22,1,1',
  '2026-12-27T14:00,Codex,gpt-5.4,99,1,99,0,2',
].join('\n'),'test.csv').records)

test('all-time totals include cache and reasoning once and namespace session IDs', () => {
  assert.deepEqual(aggregate(data), {
    total: 215, input: 189, output: 26, cached: 144, reasoning: 4, sessions:3, count:4,
  })
  assert.deepEqual(groups(data,'model').map(m => [m.name, m.total]), [
    ['gpt-5.4',115], ['claude-opus-4-5',60], ['claude-sonnet-4-5',40],
  ])
  assert.equal(groups(data,'tool')[0].name, 'Codex')
  assert.equal(pct(1,100000), '<0.01%')
})
test('inclusive local date filters combine with tool filters', () => {
  assert.equal(aggregate(filterRows(data,{ label:'Today' },'Codex',now)).total,100)
  assert.equal(aggregate(filterRows(data,{ label:'Custom',from:'2026-10-22',to:'2026-10-22' },'',now)).total,15)
})
test('shared summary keeps per-tool session IDs, missing IDs, and cross-model sessions distinct', () => {
  const rows = [...data, { ...data[0], session:'' }, { ...data[1], model:data[0].model }]
  const { all, tool, model } = summarizeUsage(rows)
  assert.deepEqual(all, { input: 338, output: 37, cached: 265, reasoning: 5, total: 375, count: 6, sessions: 3 })
  assert.deepEqual(tool.map(t => [t.name, t.total, t.sessions]), [['Codex',215,2], ['Claude Code',160,1]])
  assert.deepEqual(model.map(m => [m.name, m.total, m.sessions, m.tools]), [
    ['gpt-5.4',275,3,['Codex','Claude Code']],
    ['claude-opus-4-5',60,1,['Claude Code']],
    ['claude-sonnet-4-5',40,1,['Claude Code']],
  ])
  const empty = summarizeUsage([])
  assert.equal(empty.all.count, 0)
  assert.deepEqual([empty.model, empty.tool], [[], []])
})
test('reading filtered rows defers aggregation and pricing, and repeat visits reuse the same results', () => {
  let inputs = 0, writes = 0
  const row = { ...data[0],
    get input() { inputs++; return data[0].input },
    get cacheWrite() { writes++; return 0 },
  }
  const selected = selectUsage([row], { label:'Today' }, 'Codex', now)
  assert.equal(selected.rows[0], row)
  assert.equal(inputs, 0)
  const summary = selected.summary
  assert.equal(summary.all.total, 100)
  assert.equal(writes, 0)
  const trend = selected.trend
  assert.ok(writes > 0)
  const reads = [inputs, writes]
  assert.equal(selected.summary, summary)
  assert.equal(selected.trend, trend)
  assert.deepEqual([inputs, writes], reads)
  const free = { tool:row.tool, model:row.model, rate:{ input:0, cached:0, output:0, write:0, write1h:0 } }
  assert.equal(selectUsage([row], all, '', now, [free]).trend.costs.total.total, 0)
  assert.ok(trend.costs.total.total > 0)
})
test('refreshes reuse the current interval until a chart tick or day boundary', () => {
  const tick = Date.parse('2026-12-27T14:10:00')
  assert.equal(chartTime(tick+599999), tick)
  assert.equal(chartTime(tick+600000), tick+600000)
  const tomorrow = Date.parse('2026-12-28T00:00:00')
  assert.equal(chartTime(tomorrow), tomorrow)
  for (const time of [tick-1,tick+12345,tomorrow-1,tomorrow]) {
    for (const range of [...timeframes.map(label => ({ label })), all, { label:'Custom', from:'2026-12-27', to:'2026-12-27' }]) {
      const current = selectUsage(data, range, '', chartTime(time))
      const rows = filterRows(data, range, '', time)
      assert.deepEqual(current.rows, rows)
      assert.deepEqual(current.trend, series(rows, range, time))
    }
  }
})
test('date labels distinguish the requested span from observed activity without repeating a single day', () => {
  assert.equal(dateSpan(data[2].time, now), 'Dec 27, 2026')
  assert.equal(dateSpan(data.at(-1).time, now), 'Oct 22, 2026 – Dec 27, 2026')
  assert.equal(dateSpan(bounds({ label: '3 months' }, now).start, now, true), 'Oct 1 – Dec 27')
  assert.equal(dateSpan(now, Date.parse('2027-01-01T00:00:00'), true), 'Dec 27, 2026 – Jan 1, 2027')
})
test('calendar presets start at local midnight and include today across a year boundary', () => {
  const saturday = Date.parse('2027-01-02T11:20:00')
  const starts = {
    Today: '2027-01-02', 'This week': '2026-12-27', 'This month': '2027-01-01',
    '3 months': '2026-11-01', 'This year': '2027-01-01',
  }
  assert.deepEqual(timeframes, Object.keys(starts))
  for (const label of timeframes) {
    assert.deepEqual(bounds({ label }, saturday), {
      start: Date.parse(starts[label] + 'T00:00:00'),
      end: Date.parse('2027-01-03T00:00:00'),
    }, label)
  }
  const sunday = Date.parse('2027-01-03T00:00:00')
  assert.equal(bounds({ label: 'This week' }, sunday).start, sunday)
})
test('Today groups ten-minute intervals from local midnight through the current interval', () => {
  const range = { label: 'Today' }
  const activity = events(parseImport([
    'timestamp,tool,model,input,output,cached',
    '2026-12-26T23:59:59,Gemini CLI,gemini-2.5-flash,99,0,0',
    '2026-12-27T00:00:00,Gemini CLI,gemini-2.5-flash,5,1,2',
    '2026-12-27T14:09:59,Gemini CLI,gemini-2.5-flash,20,3,7',
    '2026-12-27T14:10:00,Gemini CLI,gemini-2.5-flash,11,2,9',
  ].join('\n'), 'today.csv').records)
  const { bins, interval } = series(filterRows(activity, range, '', now), range, now)
  assert.equal(interval, '10 minutes')
  assert.equal(bins.length, 14 * 6 + 2)
  assert.equal(bins[0].time, Date.parse('2026-12-27T00:00:00'))
  assert.equal(bins[0].total, 6)
  assert.ok(bins.every(b => b.until - b.time === 600000))
  assert.equal(bins.at(-1).time, now)
  assert.deepEqual(bins.slice(-3).map(b => [b.total, b.cached]), [[0, 0], [23, 7], [13, 9]])
})
test('This week stays hourly on Sunday and across local midnight on Monday', () => {
  const week = { label: 'This week' }
  const monday = Date.parse('2026-12-28T00:00:00')
  const activity = events(parseImport([
    'timestamp,tool,model,input,output,cached',
    '2026-12-26T23:59:59,Gemini CLI,gemini-2.5-flash,99,0,0',
    '2026-12-27T00:00:00,Gemini CLI,gemini-2.5-flash,10,2,5',
    '2026-12-27T12:30:00,Gemini CLI,gemini-2.5-flash,30,4,15',
    '2026-12-28T00:00:00,Gemini CLI,gemini-2.5-flash,2,1,1',
  ].join('\n'), 'week.csv').records)
  const chart = at => series(filterRows(activity, week, '', at), week, at)
  const sunday = chart(now)
  assert.equal(sunday.interval, 'hour')
  assert.equal(sunday.bins.length, 15)
  assert.equal(sunday.bins[0].total, 12)
  assert.equal(sunday.bins[12].total, 34)
  const next = chart(monday)
  assert.equal(next.interval, 'hour')
  assert.equal(next.bins.length, 25)
  assert.ok(next.bins.every(b => b.until - b.time === 3600000))
  assert.deepEqual(next.bins.slice(0, 15), sunday.bins)
  assert.equal(next.bins.at(-1).time, monday)
  assert.deepEqual(next.bins.slice(-2).map(b => [b.total, b.cached]), [[0, 0], [3, 1]])
})
test('short intervals follow elapsed time across local daylight saving changes', () => {
  // These Sundays last 23 and 25 hours in US Eastern time, and 24 hours in UTC.
  for (const [sunday, monday] of [['2026-03-08', '2026-03-09'], ['2026-11-01', '2026-11-02']]) {
    const start = Date.parse(sunday + 'T00:00:00')
    const end = Date.parse(monday + 'T00:00:00')
    const hours = (end - start) / 3600000
    const day = series([], { label: 'Today' }, end - 1)
    const week = series([], { label: 'This week' }, end)
    assert.equal(day.bins.length, hours * 6)
    assert.equal(day.bins.at(-1).until, end)
    assert.equal(week.bins.length, hours + 1)
    assert.equal(week.bins.at(-1).time, end)
  }
})
test('3 months clips Sunday-based weeks to the selected 92 days, including both partial weeks', () => {
  const range = { label: '3 months' }
  const yearEnd = Date.parse('2026-12-31T23:59:59')
  const activity = events(parseImport([
    'timestamp,tool,model,input,output,cached',
    '2026-09-30T23:59:59,Gemini CLI,gemini-2.5-flash,100,0,0',
    '2026-10-01T00:00:00,Gemini CLI,gemini-2.5-flash,10,0,7',
    '2026-10-03T23:59:59,Gemini CLI,gemini-2.5-flash,1,1,0',
    '2026-10-04T00:00:00,Gemini CLI,gemini-2.5-flash,20,1,0',
    '2026-12-31T23:59:59,Gemini CLI,gemini-2.5-flash,1,2,1',
    '2027-01-01T00:00:00,Gemini CLI,gemini-2.5-flash,200,0,0',
  ].join('\n'), 'records.csv').records)
  const filtered = filterRows(activity, range, '', yearEnd)
  assert.equal(filtered.length, 4)
  const { bins, interval } = series(filtered, range, yearEnd)
  assert.equal(interval, 'week')
  assert.equal(bins.length, 14)
  assert.equal(bins[0].time, Date.parse('2026-10-01T00:00:00'))
  assert.equal(bins[0].until, Date.parse('2026-10-04T00:00:00'))
  assert.ok(bins.slice(1).every(b => new Date(b.time).getDay() === 0 && new Date(b.time).getHours() === 0))
  assert.deepEqual(bins.slice(0, 3).map(b => b.total), [12, 21, 0])
  assert.equal(bins.at(-1).time, Date.parse('2026-12-27T00:00:00'))
  assert.equal(bins.at(-1).until, Date.parse('2027-01-01T00:00:00'))
  assert.equal(bins.at(-1).total, 3)
  assert.equal(aggregate(filtered).cached, 8)
})
test('This month groups local calendar days, including leap day', () => {
  const leapDay = Date.parse('2024-02-29T23:00:00')
  const { bins, interval } = series([], { label: 'This month' }, leapDay)
  assert.equal(interval, 'day')
  assert.equal(bins.length, 29)
  assert.equal(localDate(bins[0].time), '2024-02-01')
  assert.equal(localDate(bins.at(-1).time), '2024-02-29')
  assert.equal(localDate(bins.at(-1).until), '2024-03-01')
})
test('This year charts one bin per month through the current month', () => {
  const range = { label: 'This year' }
  const { bins, interval } = series(data, range, now)
  assert.equal(interval, 'month')
  assert.equal(localDate(bins[0].time), '2026-01-01')
  assert.equal(localDate(bins.at(-1).time), '2026-12-01')
  assert.deepEqual(bins.map(b => b.total), [...Array(9).fill(0), 15, 0, 200])
  assert.equal(series([], range, Date.parse('2026-02-07T12:00:00')).bins.length, 2)
})
test('chart totals match the filtered dashboard, including cached input, for every date selection', () => {
  const custom = { label: 'Custom', from: '2026-12-19', to: '2026-12-27' }
  for (const range of [...timeframes.map(label => ({ label })), all, custom]) {
    const filtered = filterRows(data, range, '', now)
    const totals = aggregate(filtered)
    const { bins } = series(filtered, range, now)
    for (const key of ['total', 'input', 'cached', 'output']) {
      assert.equal(bins.reduce((sum, b) => sum + b[key], 0), totals[key], range.label + ' ' + key)
    }
  }
  assert.equal(series([], custom, now).bins.length, 9)
  assert.ok(series([], all, now).bins.every(b => !b.total))
})
test('CSV export can be reimported and protects spreadsheet cells beginning with formulas', () => {
  assert.deepEqual(events(parseImport(exportActivity(data), 'activity.csv').records), data)
  assert.equal(csv([['=SUM(A1)', 'one,two', 'three"four']]), "'=SUM(A1),\"one,two\",\"three\"\"four\"")
})
