import type { Row } from './usage.ts'

// Standard text API prices in USD per million tokens. See README for sources.
// Keep rates attached to individual requests so context thresholds are never
// applied to a day's (or a model's) combined input.
export type Rate = {
  input: number
  cached: number
  output: number
  write: number
  write1h: number
}
export type Override = { tool: string, model: string, rate: Rate }
export type Price = Rate & { provider: string, above: number, proxy?: string }
type Tier = [above: number, input: number, cached: number, output: number, write?: number, write1h?: number]
const catalog = new Map<string, Price[]>()
function register(provider: string, ids: string, ...tiers: Tier[]) {
  const prices = tiers.map(([above, input, cached, output, write = input, write1h = write]) =>
    ({ input, cached, output, write, write1h, provider, above }))
  for (const id of ids.split(' ')) catalog.set(id, prices)
}

function openai(ids: string, input: number, cached: number, output: number, writes = true) {
  const write = writes ? input * 1.25 : input
  register('OpenAI', ids, [0,input,cached,output,write], [272000,input*2,cached*2,output*1.5,write*2])
}
openai('gpt-6.3-astra gpt-6.2-astra', 8, .4, 40)
openai('gpt-6.2-sol gpt-6.1-sol', 2, .1, 10)
openai('gpt-6.1-terra', 1, .05, 5)
openai('gpt-6-luna', .1, .01, .5)
openai('gpt-6-astra', 10, 1, 50)
openai('gpt-6-sol', 2, .2, 10)
openai('gpt-5.6-sol', 5, .5, 30)
openai('gpt-5.6-terra', 2, .2, 12)
openai('gpt-5.6-luna', .2, .02, 1.2)
openai('gpt-5.5', 5, .5, 30, false)
openai('gpt-5.4', 2.5, .25, 15, false)
register('OpenAI','gpt-5.4-mini', [0,.75,.075,4.5])
register('OpenAI','gpt-5.4-nano', [0,.2,.02,1.25])
register('OpenAI','gpt-5.3-codex gpt-5.2-codex gpt-5.2', [0,1.75,.175,14])
register('OpenAI','gpt-5.1 gpt-5.1-codex gpt-5-codex gpt-5', [0,1.25,.125,10])
register('OpenAI','gpt-5-mini', [0,.25,.025,2])
register('OpenAI','gpt-4.1', [0,2,.5,8])
register('OpenAI','gpt-4.1-mini', [0,.4,.1,1.6])
register('OpenAI','gpt-4o', [0,2.5,1.25,10])
register('OpenAI','gpt-4o-mini', [0,.15,.075,.6])

register('Anthropic','claude-opus-5-6 claude-opus-5-5', [0,4,.2,20,5,8])
register('Anthropic','claude-opus-5 claude-opus-4-8 claude-opus-4-7 claude-opus-4-6 claude-opus-4-5', [0,5,.5,25,6.25,10])
register('Anthropic','claude-opus-4-1 claude-opus-4', [0,15,1.5,75,18.75,30])
register('Anthropic','claude-sonnet-5-6 claude-sonnet-5-5', [0,2,.1,10,2.5,4])
register('Anthropic','claude-sonnet-5', [0,2,.2,10,2.5,4])
register('Anthropic','claude-sonnet-4-6 claude-sonnet-4-5 claude-sonnet-4', [0,3,.3,15,3.75,6])
register('Anthropic','claude-haiku-4-5', [0,1,.1,5,1.25,2])

register('Google','gemini-3.1-pro-preview', [0,2,.2,12], [200000,4,.4,18])
register('Google','gemini-3-flash-preview', [0,.5,.05,3])
register('Google','gemini-2.5-pro', [0,1.25,.125,10], [200000,2.5,.25,15])
register('Google','gemini-2.5-flash', [0,.3,.03,2.5])
register('Google','gemini-2.5-flash-lite', [0,.1,.01,.4])

// Alibaba Cloud Model Studio Global (US). Use explicit cache read/write prices.
register('Alibaba Cloud','qwen3.5-plus', [0,.115,.012,.688,.143], [128000,.287,.029,1.72,.358], [256000,.573,.057,3.44,.717])
register('Alibaba Cloud','qwen3.6-plus', [0,.276,.028,1.651,.344], [256000,1.101,.111,6.602,1.376])
for (const model of ['qwen3.5', 'qwen3.6']) {
  const proxy = model + '-plus'
  catalog.set(model, catalog.get(proxy)!.map(rate => ({ ...rate, proxy })))
}

export const rateFields = ['input','cached','output','write','write1h'] as const
export function validOverrides(value: unknown): value is Override[] {
  return Array.isArray(value) && value.every(o => typeof o?.tool === 'string' && typeof o.model === 'string' &&
    rateFields.every(key => Number.isFinite(o.rate?.[key]) && o.rate[key] >= 0 && o.rate[key] <= 1e6))
}

function normalize(model: string) {
  const id = model.trim().toLowerCase().replace(/^(openai|anthropic|google|alibaba|qwen|models)\//,'')
    .replace(/-(?:20\d\d-?\d\d-?\d\d)$/, '').replace(/[\s_]+/g, '-')
  return id.startsWith('claude-') ? id.replaceAll('.', '-') : id
}
function tiersFor(model: string, custom?: Rate) {
  return custom ? [{ ...custom, provider: 'Custom', above: 0 }] : catalog.get(normalize(model))
}
export function lookup(model: string, input: number, custom?: Rate): Price | undefined {
  return tiersFor(model,custom)?.findLast(tier => tier.above === 0 || input > tier.above)
}

export function charge(row: Row, rate: Rate) {
  const writes = row.cacheWrite ?? 0, hour = row.cacheWrite1h ?? 0
  const uncached = (row.input - row.cached - writes) * rate.input / 1e6
  const reads = row.cached * rate.cached / 1e6
  const creation = ((writes-hour) * rate.write + hour * rate.write1h) / 1e6
  const output = row.output * rate.output / 1e6
  return { uncached, reads, creation, output, total: uncached + reads + creation + output }
}

function empty() {
  return { uncached: 0, reads: 0, creation: 0, output: 0, total: 0, priced: 0, missing: 0, proxy: false, custom: false }
}
export type Estimate = ReturnType<typeof empty>
export type Line = { tool: string, model: string, price?: Price, estimate: Estimate, writes: number, hour: number }
export const keyFor = (tool: string, model: string) => tool + '\0' + model

function add(target: Estimate, value: Estimate) {
  target.uncached += value.uncached
  target.reads += value.reads
  target.creation += value.creation
  target.output += value.output
  target.total += value.total
  target.priced += value.priced
  target.missing += value.missing
  target.proxy ||= value.proxy
  target.custom ||= value.custom
}

// Share the unrounded per-request price with the chart before aggregation.
// A missing rate is distinct from a custom rate of zero.
export function prices<T extends Row>(rows: T[], overrides: Override[] = [], onPrice?: (row: T, usd: number | null) => void) {
  const custom = new Map(overrides.map(o => [keyFor(o.tool, o.model), o.rate]))
  const byTier = new Map<string,Line>()
  const rates = new Map<string, Price[] | undefined>()
  for (const row of rows) {
    const id = keyFor(row.tool, row.model)
    if (!rates.has(id)) {
      rates.set(id, tiersFor(row.model, custom.get(id)))
    }
    const price = rates.get(id)?.findLast(tier => tier.above === 0 || row.input > tier.above)
    const key = id + '\0' + (price?.above ?? 0)
    let line = byTier.get(key)
    if (!line) {
      line = { tool: row.tool, model: row.model, price, estimate: empty(), writes: 0, hour: 0 }
      byTier.set(key, line)
    }
    const subtotal = line.estimate
    const tokens = row.input + row.output
    line.writes += row.cacheWrite ?? 0
    line.hour += row.cacheWrite1h ?? 0
    if (!price) {
      subtotal.missing += tokens
      onPrice?.(row, null)
      continue
    }
    const cost = charge(row, price)
    onPrice?.(row, cost.total)
    subtotal.uncached += cost.uncached
    subtotal.reads += cost.reads
    subtotal.creation += cost.creation
    subtotal.output += cost.output
    subtotal.total += cost.total
    subtotal.priced += tokens
    subtotal.proxy ||= !!price.proxy
    subtotal.custom ||= price.provider === 'Custom'
  }
  const tool = new Map<string, Estimate>(), model = new Map<string, Estimate>()
  const total = empty()
  const lines = [...byTier.values()].sort((a,b) => b.estimate.total - a.estimate.total)
  for (const line of lines) {
    if (!tool.has(line.tool)) tool.set(line.tool,empty())
    if (!model.has(line.model)) model.set(line.model,empty())
    add(tool.get(line.tool)!,line.estimate)
    add(model.get(line.model)!,line.estimate)
    add(total,line.estimate)
  }
  return { tool, model, total, lines }
}
export type Costs = ReturnType<typeof prices>
const usd = new Intl.NumberFormat('en-US', { currency: 'USD', style: 'currency' })
export const dollars = (value: number) => value > 0 && value < .005 ? '<$0.01' : usd.format(value)
export const costLabel = (item: Estimate) => item.priced ? dollars(item.total) : '—'
export const rateNote = (item: Estimate) => [
  item.missing ? item.priced ? 'Partial estimate' : 'No rate' : '',
  item.proxy ? 'Qwen Plus estimate' : '',
  item.custom ? 'Custom rates' : '',
].filter(Boolean).join(' · ')
