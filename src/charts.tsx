import { useId, useMemo, useState, type ReactNode } from 'react'
import { ArrowDownLeft, ArrowUpRight, Database, Layers3 } from 'lucide-react'
import { Dropdown } from './controls'
import { aggregate, compact, dateSpan, groups, midnight, number, pct, shortDate, type Event, type series } from './usage'
import { dollars } from './pricing'

const metrics = [
  { field: 'total', name: 'Total tokens', color: '#7047f5', Icon: Layers3 },
  { field: 'input', name: 'Input tokens', color: '#3484eb', Icon: ArrowDownLeft },
  { field: 'output', name: 'Output tokens', color: '#08a486', Icon: ArrowUpRight },
  { field: 'cached', name: 'Cached input', color: '#ee9536', Icon: Database },
] as const

const costMetric = { field: 'cost', name: 'Est. API cost', color: '#d23886' } as const
const chartMetrics = [metrics[0], costMetric, ...metrics.slice(1)]
type Metric = typeof chartMetrics[number]['field']
type Trend = ReturnType<typeof series>
type Bins = Trend['bins']
const colors = ['#7047f5', '#448af3', '#19b79d', '#ffaf55', '#bdabf9']
export const prettyModel = (name: string) => name.replace(/^gpt-/i, 'GPT-').replace(/-(sol|astra|terra|luna)$/i, (_, s) => ' ' + s[0].toUpperCase() + s.slice(1))

// Horizontal tangents at extrema, with control points limited to each interval.
// The curve passes through each measured value without negative overshoot.
function curve(values: number[], width: number, height: number, max: number) {
  if (values.length < 2) values = [values[0] ?? 0, values[0] ?? 0]
  const step = width / (values.length - 1)
  const ys = values.map(n => height - height * n / max)
  const slope = ys.map((y, i) => {
    const a = y - ys[i - 1], b = ys[i + 1] - y
    return a * b > 0 ? (2 * a * b) / (a + b) : 0
  })
  let d = 'M0 ' + ys[0]
  for (let i = 1; i < ys.length; i++) {
    d += ' C' + [(i - 2/3) * step, ys[i-1] + slope[i-1] / 3, (i - 1/3) * step,
      ys[i] - slope[i] / 3, i * step, ys[i]].join(' ')
  }
  return d
}

function Area({ values, color, scale, mini = false }: {
  values: (number | null)[], color: string, scale: number, mini?: boolean
}) {
  const id = useId()
  // Split the line at intervals with no applicable price. An isolated
  // priced interval still gets a marker at its actual position.
  const step = 800 / Math.max(1, values.length - 1)
  const segments: ReactNode[] = []
  let points: number[] = []
  values.forEach((value, i) => {
    if (value === null) return
    points.push(value)
    if (values[i + 1] != null) return
    const width = (points.length - 1) * step
    const d = curve(points, width, 200, scale)
    segments.push(points.length === 1
      ? <circle key={i} cx={i * step} cy={200 - 200 * value / scale} r="4" fill={color}/>
      : <g key={i} transform={'translate(' + (i * step - width) + ' 0)'}>
          <path d={d + ' L' + width + ' 200 L0 200 Z'} fill={'url(#' + id + ')'}/>
          <path d={d} fill="none" stroke={color} strokeWidth={mini ? 1.8 : 2.7} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>
        </g>)
    points = []
  })
  return <svg className={mini ? 'spark' : 'area'} viewBox="0 0 800 200" preserveAspectRatio="none" aria-hidden>
    <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
      <stop offset="0%" stopColor={color} stopOpacity={mini ? .20 : .27}/>
      <stop offset="100%" stopColor={color} stopOpacity=".015"/>
    </linearGradient></defs>
    {segments}
  </svg>
}

export function Metrics({ rows, bins, cost }: { rows: Event[], bins: Bins, cost: ReactNode }) {
  const sum = useMemo(() => aggregate(rows), [rows])
  const notes = {
    total: sum.sessions ? number(sum.sessions) + (sum.sessions === 1 ? ' session' : ' sessions')
      : number(sum.count) + (sum.count === 1 ? ' record' : ' records'),
    input: sum.total ? pct(sum.input, sum.total) + ' of total' : 'No input',
    output: sum.total ? pct(sum.output, sum.total) + ' of total' : 'No output',
    cached: sum.input ? pct(sum.cached, sum.input) + ' of input' : 'No input',
  }
  return <section className="metrics" aria-label="Token totals">
    {metrics.map(({ field, name, Icon, color }) => {
      const values = bins.map(item => item[field])
      return <div key={field} className="card metric" title={number(sum[field]) + ' ' + name.toLowerCase()}>
        <div className="metric-label"><span style={{ color, backgroundColor: color + '16' }}><Icon size={18} strokeWidth={2.15}/></span>{name}</div>
        <div className="metric-number">{compact(sum[field])}</div>
        <div className="metric-note">{notes[field]}</div>
        {sum[field] > 0 && bins.length > 1 && <Area mini color={color} values={values} scale={Math.max(1, ...values)}/>}
      </div>
    })}
    {cost}
  </section>
}

function maxAxis(max: number, money: boolean) {
  if (!max) return money ? 1 : 4
  const step = money ? max / 4 : Math.max(1, max / 4)
  const base = 10 ** Math.floor(Math.log10(step))
  const multiple = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7.5, 8, 10]
    .find(m => m * base >= step && (money || Number.isInteger(m * base)))
  return 4 * base * (multiple ?? 10)
}

const preciseUSD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumSignificantDigits: 4 })
const usdValue = (value: number) => value > 0 && value < .01 ? preciseUSD.format(value) : dollars(value)
function usdTick(value: number) {
  if (value >= 1000) return '$' + compact(value)
  if (value >= .01 && !Number.isInteger(value) && Number.isInteger(value * 100)) return dollars(value)
  return preciseUSD.format(value)
}

const intervalNames = {
  '10 minutes': '10 min', hour: 'Hourly', day: 'Daily', week: 'Weekly', month: 'Monthly', custom: '',
}
const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short' })
const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' })

// Keep every point available to hover and keyboard navigation. Only the
// axis labels are spaced out so dense time series stay readable.
function axisTicks(bins: Bins, interval: Trend['interval']) {
  const last = bins.length - 1
  if (interval === 'hour' && midnight(bins[0].time) !== midnight(bins[last].time)) {
    return bins.flatMap(({ time }, i) => time === midnight(time) ? [{ i, label: weekday.format(time) }] : [])
  }
  if (interval === '10 minutes' || interval === 'hour') {
    const stride = [1, 2, 3, 4, 6, 12, 18, 24].find(n => last <= n * 6) ?? 30
    return bins.flatMap(({ label }, i) => i % stride === 0 ? [{ i, label }] : [])
  }
  const count = interval === 'month' ? bins.length : Math.min(bins.length, 7)
  return Array.from({ length: count }, (_, index) => {
    const i = count === 1 ? 0 : Math.round(last * index / (count - 1))
    return { i, label: bins[i].label }
  })
}

function Plot({ bins, interval, field, color }: Pick<Trend, 'bins' | 'interval'> & { field: Metric, color: string }) {
  const [active, setActive] = useState(-1)
  const item = bins[active]
  const money = field === 'cost'
  const values = bins.map(b => money && b.missing > 0 && b.missing === b.total ? null : b[field])
  const max = maxAxis(Math.max(...values.map(v => v ?? 0)), money)
  const x = (i: number) => bins.length === 1 ? 50 : i / (bins.length - 1) * 100
  const ticks = useMemo(() => axisTicks(bins, interval), [bins, interval])
  const description = (b: Bins[number]) => {
    if (interval === '10 minutes') return clock.format(b.time) + ' – ' + clock.format(b.until)
    if (interval === 'hour') return shortDate(b.time) + ', ' + b.label
    return midnight(b.time) === midnight(b.until - 1) ? shortDate(b.time) : dateSpan(b.time, b.until - 1, true)
  }
  return <div className="plot" style={money ? { marginLeft: max < .001 ? 98 : 66 } : undefined} tabIndex={0} role="group"
    aria-label={(money ? 'Estimated API cost in US dollars' : 'Token usage') + '. Use the left and right arrows to explore values.'}
    onPointerMove={e => {
      const box = e.currentTarget.getBoundingClientRect()
      setActive(Math.round(Math.max(0, Math.min(1, (e.clientX - box.left)/box.width)) * (bins.length-1)))
    }} onPointerLeave={() => setActive(-1)} onFocus={() => setActive(bins.length-1)} onBlur={() => setActive(-1)}
    onKeyDown={e => {
      if (e.key === 'ArrowRight') setActive(Math.min(bins.length - 1, active+1))
      if (e.key === 'ArrowLeft') setActive(Math.max(0, active-1))
      if (e.key === 'Escape') setActive(-1)
    }}>
    {[4, 3, 2, 1, 0].map(tick => <div key={tick} className={'grid-line line-' + tick}
      style={{ bottom: tick * 25 + '%' }}><span>{(money ? usdTick : compact)(max * tick / 4)}</span></div>)}
    {bins.length === 1
      ? <div className="single-bar" style={{ height: bins[0][field] / max * 100 + '%', background: color }}/>
      : <Area color={color} scale={max} values={values}/>}
    {ticks.map(({i, label}) => <span key={i} className="x-label" style={{ left: x(i) + '%' }}>{label}</span>)}
    {item && <>
      <span className="crosshair" style={{ left: x(active) + '%' }}/>
      {values[active] !== null && <span className="point" style={{ left: x(active) + '%', bottom: item[field]/max*100 + '%', borderColor: color }}/>}
      <div className="tooltip" role="status" style={x(active) > 50 ? { right: (100-x(active)) + '%'} : { left: x(active) + '%' }}>
        <strong>{description(item)}</strong>
        {money && <div><span className="dot" style={{ background: color }}/>{costMetric.name}
          <b>{values[active] === null ? 'No rate' : usdValue(item.cost)}</b></div>}
        {(money ? [metrics[0]] : metrics).map(m => <div key={m.field}><span className="dot" style={{ background: m.color }}/>{m.name}<b>{number(item[m.field])}</b></div>)}
        {money && item.missing > 0 && <div className="unpriced">{number(item.missing)} unpriced tokens</div>}
      </div>
    </>}
  </div>
}

export function ActivityChart({ bins, interval, costs, hasRows, openRates }: Trend & { hasRows: boolean, openRates: () => void }) {
  const [field, setField] = useState<Metric>('total')
  const color = chartMetrics.find(m => m.field === field)!.color
  const showCost = field === 'cost'
  const first = bins[0].time, last = bins.at(-1)!.until - 1
  return <section className="card chart-card">
    <div className="bar">
      <h2>Token activity</h2>
      <div className="plot-sub">
        <span>{dateSpan(first, last, true)}{intervalNames[interval] && ' · ' + intervalNames[interval]}</span>
        <Dropdown mini label="Chart metric" value={field} select={v => setField(v as Metric)}
          choices={chartMetrics.map(m => ({ label: m.name, value: m.field, icon: <span className="dot" style={{ backgroundColor: m.color }}/> }))}/>
      </div>
    </div>
    {showCost && costs.total.priced > 0 && costs.total.missing > 0 &&
      <button className="unpriced" onClick={openRates}>Partial estimate · {compact(costs.total.missing)} unpriced tokens</button>}
    {!hasRows ? <div className="blank">No recorded usage in this period</div>
      : showCost && !costs.total.priced ? <div className="blank">No API rates for this selection.
          <button className="text-button" onClick={openRates}>Set rates</button></div>
      : <Plot key={first + field + interval} bins={bins} interval={interval} color={color} field={field}/>}
  </section>
}

export function ShareChart({ rows }: { rows: Event[] }) {
  const [by, setBy] = useState<'model'|'tool'>('model')
  const [hover, setHover] = useState(-1)
  const list = useMemo(() => groups(rows, by).filter(item => item.total > 0), [rows, by])
  const sum = list.reduce((a,b) => a+b.total,0)
  const slices = list.length > 5 ? [...list.slice(0,4), {
    name: 'Other', total: list.slice(4).reduce((v,item) => v + item.total,0),
  }] : list
  let offset = 0
  const focus = slices[hover]
  return <section className="card share">
    <div className="bar"><h2>Token share</h2>
      <Dropdown mini label="Group token share" value={by} select={v => setBy(v === 'tool' ? 'tool' : 'model')}
        choices={[{value:'model', label:'By model'}, {value:'tool', label:'By tool'}]}/>
    </div>
    {!sum ? <div className="blank">No tokens to compare</div> :
    <div className="ring-wrap" onMouseLeave={() => setHover(-1)}>
      <div className="ring">
        <svg viewBox="0 0 120 120" aria-hidden>
          {slices.map((item,i) => {
            const part = item.total / sum * 100
            const gap = slices.length === 1 ? 0 : Math.min(.62, part * .15)
            const start = offset
            offset += part
            return <circle key={i} cx="60" cy="60" r="49" strokeWidth="18" pathLength="100" fill="none"
              stroke={colors[i]} strokeDasharray={(part-gap) + ' ' + (100 - part + gap)}
              strokeDashoffset={-start - gap/2} transform="rotate(-90 60 60)"
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(-1)}
              opacity={focus && i !== hover ? .32 : 1}/>
          })}
        </svg>
        <div><strong>{compact(focus?.total ?? sum)}</strong><span>{focus ? pct(focus.total, sum) : 'Tokens'}</span></div>
      </div>
      <div className="legend">
        {slices.map((item,i) => <div key={i} tabIndex={0}
          title={(item.name === 'Other' ? list.slice(4).map(i => i.name).join(', ') : item.name) + ' · ' + number(item.total) + ' tokens'}
          onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(-1)}
          onFocus={() => setHover(i)} onBlur={() => setHover(-1)}>
          <span className="dot" style={{ background: colors[i] }}/><span>{by === 'model' ? prettyModel(item.name) : item.name}</span>
          <b>{pct(item.total, sum)}</b></div>)}
      </div>
    </div>}
  </section>
}
