import test from 'node:test'
import assert from 'node:assert/strict'
import { prices, lookup, costLabel, rateNote, validOverrides } from '../src/pricing.ts'
import { parseImport } from '../server/imports.mjs'
import { events, exportActivity, filterRows, series, timeframes } from '../src/usage.ts'

const base = {tool:'Codex', model:'gpt-6.3-astra', input:100000, cached:90000, output:2000, reasoning:500}
const near = (a,b) => assert.ok(Math.abs(a-b) < 1e-9, a + ' != ' + b)
test('cached tokens replace ordinary input, reasoning is already in output', () => {
  const {total} = prices([base])
  near(total.uncached,.08)
  near(total.reads,.036)
  near(total.output,.08)
  near(total.total,.196)
  assert.equal(total.priced,102000)
  assert.equal(costLabel(total),'$0.20')
})
test('uses context tiers per request with cached input included in threshold', () => {
  const short = {...base,input:272000,cached:270000}
  const long = {...short,input:272001}
  const p = prices([short,short,long])
  near(p.total.total, 2*(2000*8+270000*.4+2000*40)/1e6 + (2001*16+270000*.8+2000*60)/1e6)
  assert.equal(p.lines.length,2)
  assert.equal(lookup('gpt-5.5',272001).cached,1)
  assert.equal(lookup('gpt-6-sol',1000).cached,.2)
  assert.equal(lookup('gpt-6.1-sol',1000).cached,.1)
})
test('write durations survive CSV roundtrips and use distinct creation rates', () => {
  const row = {...base, model:'claude-sonnet-4-5-20250929', cached:80000,cacheWrite:15000,cacheWrite1h:5000,
    tool:'Claude Code', timestamp:'2026-12-15T23:00:00Z',session:'a'}
  const { records: parsed } = parseImport(exportActivity(events([row])), 'x.csv')
  const {total} = prices(parsed)
  near(total.uncached,.015)
  near(total.reads,.024)
  near(total.creation,.0375+.03)
  near(total.output,.03)
})
test('Codex, Claude Code and Gemini CLI costs reconcile by tool and model across context tiers', () => {
  const gemini = {...base, tool:'Gemini CLI', model:'gemini-2.5-pro'}
  const p = prices([base, {...base, tool:'Claude Code', model:'claude-sonnet-4-5'},
    gemini, {...gemini, input:210000}])
  near(p.tool.get('Codex').total,.196)
  near(p.tool.get('Claude Code').total,(10000*3+90000*.3+2000*15)/1e6)
  near(p.tool.get('Gemini CLI').total,(10000*1.25+90000*.125+2000*10+120000*2.5+90000*.25+2000*15)/1e6)
  assert.equal(p.total.priced,518000)
  assert.equal(rateNote(p.total),'')
  for (const index of [p.tool, p.model]) near([...index.values()].reduce((s,r) => s+r.total,0),p.total.total)
})
test('unsupported models stay unpriced with partial coverage clearly marked', () => {
  const p = prices([base,{...base,model:'Unknown'}])
  assert.equal(p.total.missing,102000)
  assert.equal(costLabel(p.model.get('Unknown')),'—')
  assert.equal(rateNote(p.total),'Partial estimate')
  near(p.total.total,.196)
})
test('custom prices apply only to the specified model and tool and can be zero', () => {
  const override = {tool:'Codex',model:'Unknown',rate:{input:0,cached:0,output:0,write:0,write1h:0}}
  assert.equal(validOverrides([override]),true)
  assert.equal(validOverrides([{...override,rate:{...override.rate,output:-1}}]),false)
  const unknown = {...base,model:'Unknown'}
  const p = prices([base,unknown,{...unknown,tool:'Claude Code'}],[override])
  assert.equal(costLabel(p.model.get('Unknown')),'$0.00')
  assert.equal(p.tool.get('Claude Code').missing,102000)
  assert.equal(rateNote(p.tool.get('Codex')),'Custom rates')
  near(p.total.total,.196)
})

const now = Date.parse('2026-12-31T00:35:00')
const today = { label: 'Today' }
const request = (timestamp, fields = {}) => ({ ...base, session: 'a', timestamp, ...fields })

test('chart charges each request at its own tier and splits cache reads and writes before grouping', () => {
  const rows = events([
    request('2026-12-31T00:02:00', {input:272000, cached:270000}),
    request('2026-12-31T00:09:59', {input:272001, cached:270000}),
    request('2026-12-31T00:10:00', {tool:'Claude Code', model:'claude-sonnet-4-5', cached:80000,
      cacheWrite:15000, cacheWrite1h:5000}),
  ])
  const { bins, costs } = series(rows, today, now)
  near(bins[0].cost, (2000*8 + 270000*.4 + 2000*40 + 2001*16 + 270000*.8 + 2000*60) / 1e6)
  near(bins[1].cost, (5000*3 + 80000*.3 + 10000*3.75 + 5000*6 + 2000*15) / 1e6)
  near(bins[0].cost + bins[1].cost, costs.total.total)
})

test('chart distinguishes free, missing, partial and empty intervals when a custom rate changes', () => {
  const model = 'Unknown'
  const rows = events([
    request('2026-12-31T00:00:00', {model}),
    request('2026-12-31T00:10:00', {model, tool:'Claude Code'}),
    request('2026-12-31T00:20:00'),
    request('2026-12-31T00:21:00', {model, tool:'Claude Code'}),
  ])
  const rate = {input:0, cached:0, output:0, write:0, write1h:0}
  const { bins, costs } = series(rows, today, now, [{tool:'Codex', model, rate}])
  assert.deepEqual(bins.map(b => [b.total, b.missing]), [[102000,0], [102000,102000], [204000,102000], [0,0]])
  assert.deepEqual([bins[0].cost, bins[1].cost, bins[3].cost], [0, 0, 0])
  near(bins[2].cost, .196)
  assert.equal(costs.total.missing, 204000)
  const updated = series(rows, today, now, [{tool:'Codex', model, rate:{...rate, cached:2}}])
  near(updated.bins[0].cost, .18)
  near(updated.costs.total.total, .18 + .196)
  assert.equal(updated.bins[1].missing, 102000)
})

test('chart retains sub-cent charges within and across intervals', () => {
  const tiny = {input:1, cached:1, output:0, reasoning:0}
  const rows = events(['00:01','00:02','00:10'].map(time => request('2026-12-31T' + time, tiny)))
  const { bins, costs } = series(rows, today, now)
  near(bins[0].cost, .0000008)
  near(bins[1].cost, .0000004)
  near(costs.total.total, .0000012)
})

test('cost chart and dashboard agree across date ranges and tool filters', () => {
  const rows = events([
    request('2026-03-10T08:45:00'),
    request('2026-10-03T23:59:59', {tool:'Claude Code', model:'claude-sonnet-4-5'}),
    request('2026-12-27T00:00:00'),
    request('2026-12-31T00:15:00', {tool:'Gemini CLI', model:'gemini-2.5-flash'}),
    request('2026-12-31T00:25:00', {model:'Unknown'}),
  ])
  const ranges = [...timeframes, 'All time'].map(label => ({label}))
  ranges.push({label:'Custom', from:'2026-10-01', to:'2026-12-27'})
  for (const range of ranges) {
    for (const tool of ['', 'Codex', 'Claude Code', 'Gemini CLI']) {
      const filtered = filterRows(rows, range, tool, now)
      const { bins, costs } = series(filtered, range, now)
      const expected = prices(filtered).total
      near(bins.reduce((sum, b) => sum + b.cost, 0), expected.total)
      assert.equal(bins.reduce((sum, b) => sum + b.missing, 0), expected.missing)
      assert.deepEqual(costs.total, expected)
    }
  }
})
