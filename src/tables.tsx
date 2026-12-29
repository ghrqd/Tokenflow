import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Download, Search, X } from 'lucide-react'
import { compact, csv, exportActivity, fullDate, number, pct, type Event, type Source, type UsageSummary } from './usage'
import { ToolIcon } from './controls'
import { prettyModel } from './charts'
import { CostCell, type Selection } from './costs'
import { rateNote, type Costs } from './pricing'

type Save = (type: 'activity' | 'usage' | 'template', text: string) => void
const columns = [
  ['input', 'Input'], ['output', 'Output'], ['cached', 'Cached input'],
  ['sessions', 'Sessions'], ['total', 'Total tokens'],
] as const

export function Breakdown({ summary, sources, tool, save, inspect, costs, showPrices }: {
  summary: UsageSummary, sources: Source[], tool: string, save: Save, inspect: (tool: string, search:string) => void
  costs: Costs, showPrices: (scope: Selection) => void
}) {
  const [by, setBy] = useState<'tool'|'model'>('tool')
  const [sort, setSort] = useState<{key: typeof columns[number][0] | 'name' | 'cost', desc: boolean}>({key:'total', desc:true})
  const items = useMemo(() => {
    const data = summary[by].map(item => {
      const estimate = costs[by].get(item.name)!
      return {...item, estimate, cost: estimate.total}
    })
    data.sort((a,b) => {
      if (sort.key === 'cost' && !!a.estimate.priced !== !!b.estimate.priced) return a.estimate.priced ? -1 : 1
      const cmp = sort.key === 'name' ? a.name.localeCompare(b.name) : a[sort.key] - b[sort.key]
      return sort.desc ? -cmp : cmp
    })
    return data
  }, [summary, by, sort, costs])
  // Claude project files alone don't establish usage. Its row comes only
  // from supported local or imported records in the selected period.
  const missing = by === 'tool' ? sources.filter(s =>
    s.tool !== 'Claude Code' && (!tool || tool === s.tool) && s.files && !s.count &&
    !items.some(item => item.name === s.tool)) : []
  const total = summary.all.total
  const label = by === 'tool' ? 'Tool' : 'Model'
  function header(key: typeof sort.key, name: string) {
    const Icon = sort.key === key ? (sort.desc ? ArrowDown : ArrowUp) : ArrowUpDown
    return <th key={key} aria-sort={sort.key === key ? sort.desc ? 'descending' : 'ascending' : 'none'}>
      <button onClick={() => setSort({ key, desc: key === sort.key ? !sort.desc : key !== 'name' })}>
        {name}<Icon size={13}/></button>
    </th>
  }
  function exportRows() {
    save('usage', csv([[label, ...columns.map(c => c[1]), 'Est. API cost (USD)', 'Share', 'Unpriced tokens', 'Pricing notes'],
      ...items.map(item => [item.name, ...columns.map(([key]) => item[key]),
        item.estimate.priced ? item.cost.toFixed(6) : '', pct(item.total, total), item.estimate.missing, rateNote(item.estimate)])]))
  }
  return <section className="card table-card">
    <div className="bar table-title">
      <h2>Usage breakdown</h2>
      <div className="segmented">
        <button aria-pressed={by === 'tool'} onClick={() => setBy('tool')}>By tool</button>
        <button aria-pressed={by === 'model'} onClick={() => setBy('model')}>By model</button>
      </div>
      <button className="button small" disabled={!items.length} onClick={exportRows}><Download size={15}/>Export CSV</button>
    </div>
    <div className="overflow">
      <table className="usage-table"><thead><tr>{header('name',label)}
        {columns.map(([key, name]) => header(key, name))}{header('cost','Est. API cost')}<th>Share</th>
      </tr></thead>
      <tbody>
        {items.map(item => <tr key={item.name} onClick={() => inspect(by === 'tool' ? item.name : tool, by === 'tool' ? '' : item.name)}>
          <td><button className="name" title={'See activity for ' + item.name}>
            <ToolIcon name={item.tools[0]} size={26}/><span>{by === 'tool' ? item.name : prettyModel(item.name)}</span>
          </button></td>
          {columns.map(([key]) => <td key={key} className={key === 'total' ? 'strong' : ''}>
            {key === 'sessions' && !item.sessions ? '—' : number(item[key])}
          </td>)}
          <CostCell estimate={item.estimate} open={() => showPrices({by, name:item.name})}/>
          <td><div className="share-bar"><div><span style={{ width: (total ? 100*item.total/total : 0) + '%' }}/></div>{pct(item.total, total)}</div></td>
        </tr>)}
        {missing.map(s => <tr key={s.tool} className="missing">
          <td><span className="name"><ToolIcon name={s.tool} size={24}/>{s.tool}</span></td>
          <td colSpan={7}>No supported usage in local logs</td></tr>)}
      </tbody></table>
    </div>
    {!items.length && !missing.length && <div className="blank">No usage matches these filters.</div>}
  </section>
}

const pageSize = 50
export function Activity({ rows, initialQuery, save }: {rows: Event[], initialQuery: string, save: Save}) {
  const [query, setQuery] = useState(initialQuery)
  const [pageIndex, setPageIndex] = useState(0)
  const [ascending, setAscending] = useState(false)
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = !q ? rows : rows.filter(r =>
      [r.model, r.tool, prettyModel(r.model)].some(s => s.toLowerCase().includes(q)))
    return ascending ? [...filtered].reverse() : filtered
  }, [query,rows,ascending])
  const page = Math.max(0, Math.min(pageIndex, Math.ceil(matches.length / pageSize)-1))
  const start = page * pageSize
  const visible = matches.slice(start, start+pageSize)
  const Icon = ascending ? ArrowUp : ArrowDown
  const pager = <div className="pager">
    <span>{matches.length ? number(start+1) + '–' + number(start+visible.length) + ' of ' + number(matches.length) : '0 records'}</span>
    <button className="icon-button" aria-label="Previous page" disabled={page <= 0} onClick={() => setPageIndex(page-1)}><ChevronLeft size={16}/></button>
    <button className="icon-button" aria-label="Next page" disabled={start+pageSize >= matches.length} onClick={() => setPageIndex(page+1)}><ChevronRight size={16}/></button>
  </div>
  return <section className="card table-card">
    <div className="bar table-title">
      <div className="search"><Search size={16}/><input placeholder="Search tools or models" aria-label="Search tools or models" value={query}
        onChange={e => { setQuery(e.target.value); setPageIndex(0) }}/>
        {query && <button aria-label="Clear search" onClick={() => setQuery('')}><X size={15}/></button>}
      </div>
      {pager}
      <button className="button small" disabled={!matches.length} onClick={() => save('activity', exportActivity(matches))}>
        <Download size={15}/>Export CSV</button>
    </div>
    <div className="overflow">
      <table><thead><tr><th><button onClick={() => { setAscending(!ascending); setPageIndex(0) }}>Time<Icon size={13}/></button></th>
        <th className="left">Tool</th><th className="left">Model</th>
        <th>Input</th><th>Output</th><th>Cached input</th><th>Reasoning</th><th>Total tokens</th>
      </tr></thead>
      <tbody>
        {visible.map((r,i) => <tr key={i}>
          <td title={r.timestamp}>{fullDate(r.time)}<span className="time">{new Date(r.time).toLocaleTimeString('en-US')}</span></td>
          <td><span className="name"><ToolIcon name={r.tool} size={20}/><span>{r.tool}</span></span></td>
          <td className="left"><span className="clip" title={r.model}>{prettyModel(r.model)}</span></td>
          <td>{number(r.input)}</td><td>{number(r.output)}</td><td>{number(r.cached)}</td>
          <td>{number(r.reasoning)}</td><td className="strong" title={compact(r.input+r.output)}>{number(r.input+r.output)}</td>
        </tr>)}
      </tbody></table>
    </div>
    {!matches.length ? <div className="blank">No activity matches the current filters.</div> :
      <div className="bottom-page">{pager}</div>}
  </section>
}
