import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Activity as ActivityIcon, AlertCircle, Database, LayoutDashboard, LoaderCircle, RefreshCw, Upload, X } from 'lucide-react'
import { dateSpan, events, filterRows, series, type Snapshot, type Range } from './usage'
import { Filters, Timeframes } from './controls'
import { ActivityChart, Metrics, ShareChart } from './charts'
import { Activity, Breakdown } from './tables'
import { ImportDialog, Sources } from './sources'
import { ThemeToggle } from './theme'
import { validOverrides, type Override } from './pricing'
import { CostMetric, PriceDetails, type Selection } from './costs'
import './style.css'
import './pricing.css'

const views = [
  { name: 'Overview', title: 'Usage overview', icon: LayoutDashboard },
  { name: 'Activity', title: 'Activity log', icon: ActivityIcon },
  { name: 'Data sources', title: 'Data sources', icon: Database },
] as const

function App() {
  const [page, setPage] = useState(0)
  const [data, setData] = useState<Snapshot>()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const [modal, setModal] = useState(false)
  const [toast, setToast] = useState('')
  const [tool, setTool] = useState('')
  const [range, setRange] = useState<Range>({ label: 'Today' })
  const [search, setSearch] = useState('')
  const [overrides, setOverrides] = useState<Override[]>([])
  const [priceError, setPriceError] = useState(false)
  const [selection, setSelection] = useState<Selection>()
  useEffect(() => {
    if (!window.tokenflow) return
    window.tokenflow.getRates().then(values => {
      if (validOverrides(values)) setOverrides(values)
      else setPriceError(true)
    }).catch(() => setPriceError(true))
  }, [])
  async function updateRates(next: Override[]) {
    await window.tokenflow.saveRates(next)
    setOverrides(next)
    setPriceError(false)
  }
  const scanning = useRef<Promise<void> | null>(null)
  const scan = useCallback(async (manual = false) => {
    if (scanning.current) await scanning.current
    setBusy(true)
    scanning.current = (async () => {
      try {
        const snapshot: Snapshot = JSON.parse(await window.tokenflow.scan())
        setData(snapshot)
        setFailure('')
        if (manual) setToast('Local usage refreshed')
      } catch {
        setFailure(window.tokenflow ? 'Could not refresh local data. Retry the scan.' : 'Open Tokenflow in the Windows app to scan your local usage.')
      } finally {
        setBusy(false)
      }
    })()
    await scanning.current
    scanning.current = null
  }, [])
  useEffect(() => { void scan() }, [scan])
  useEffect(() => {
    if (modal || selection) return
    const timer = window.setInterval(() => { if (!document.hidden) void scan() }, 60000)
    return () => clearInterval(timer)
  }, [scan, modal, selection])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3500)
    return () => clearTimeout(timer)
  }, [toast])
  const records = useMemo(() => events(data?.records ?? []), [data])
  const tools = useMemo(() => [...new Set(records.map(r => r.tool))].sort((a,b) => a.localeCompare(b)), [records])
  const now = data?.scanned ?? Date.now()
  const filtered = useMemo(() => filterRows(records, range, tool, now), [records,range,tool,now])
  const trend = useMemo(() => series(filtered, range, now, overrides), [filtered, range, now, overrides])
  const { costs } = trend
  const time = new Date(now).toLocaleTimeString('en-US', { hour:'numeric', minute:'2-digit' })
  const warnings = data ? [...data.warnings, ...data.sources.flatMap(s => s.warnings)] : []
  function navigate(page: number, query = '') {
    setSearch(query)
    setPage(page)
    window.scrollTo(0,0)
  }
  async function save(type: 'template' | 'activity' | 'usage', text: string) {
    try {
      if (await window.tokenflow.save(type, text)) setToast('CSV saved')
    } catch {
      setToast('Could not save the CSV file.')
    }
  }
  async function changeImport(action: 'remove' | 'commit', id: string) {
    try {
      await window.tokenflow[action](id)
      await scan()
      setTool('')
      setRange({ label: 'All time' })
      if (action === 'commit') navigate(0)
      setToast(action === 'commit' ? 'Usage imported' : 'Import removed')
      return true
    } catch {
      setToast('Could not update your imported data.')
      return false
    }
  }
  return <>
    <header>
      <div className="top">
        <div className="brand"><img src="./mark.svg" width={35} height={35} alt=""/>Tokenflow</div>
        <nav>{views.map(({ name, icon: Icon }, i) =>
          <button key={name} aria-current={page === i ? 'page' : undefined} onClick={() => navigate(i)}>
            <Icon size={17}/>{name}
          </button>)}</nav>
        <div className="top-actions">
          <div className="local" title="All usage data stays on this computer"><span/>Local only</div>
          <ThemeToggle/>
        </div>
      </div>
    </header>
    <main>
      <div className="heading">
        <div>
          <h1>{views[page].title}</h1>
          <div className="timestamp">
            <button title="Refresh local usage" aria-label="Refresh local usage" onClick={() => scan(true)} disabled={busy}><RefreshCw size={14} className={busy ? 'spin' : ''}/></button>
            {data ? 'Updated at ' + time : busy ? 'Reading local logs…' : 'Waiting for local logs'}
          </div>
        </div>
        {page !== 2 && data && <Timeframes range={range} setRange={setRange}/>}
        <div className="filters">
          {page !== 2 && data && <Filters tools={tools} tool={tool} setTool={setTool} range={range} setRange={setRange}/>}
          <button className="button primary" onClick={() => setModal(true)} disabled={!data}><Upload size={16}/>Import data</button>
        </div>
      </div>
      {!!failure && <div className="notice"><AlertCircle size={17}/>{failure}<button onClick={() => scan()}>Retry</button></div>}
      {priceError && <div className="notice"><AlertCircle size={17}/>Custom rates could not be read. Estimates use the built-in prices.</div>}
      {warnings.length > 0 && <div className="notice"><AlertCircle size={17}/>{warnings[0]}
        {page !== 2 && <button onClick={() => navigate(2)}>Data sources</button>}</div>}
      {!data && !failure && <div className="loading" role="status"><LoaderCircle className="spin" size={27}/>Reading token counts from your local tools…</div>}
      {data && (page === 2 ? <Sources data={data} open={() => setModal(true)} remove={async id => { await changeImport('remove',id) }}/> :
        page === 1 ? <Activity key={tool + JSON.stringify(range)} rows={filtered} initialQuery={search} save={save}/> : <>
          {!records.length && <div className="notice">No supported usage found. Check your local logs or import a file.<button onClick={() => navigate(2)}>Data sources</button></div>}
          <Metrics rows={filtered} bins={trend.bins} cost={<CostMetric estimate={costs.total} open={() => setSelection('all')}/>}/>
          <div className="charts">
            <ActivityChart {...trend} hasRows={!!filtered.length} openRates={() => setSelection('all')}/>
            <ShareChart rows={filtered}/>
          </div>
          <Breakdown rows={filtered} sources={data.sources} save={save} tool={tool} costs={costs} showPrices={setSelection}
            inspect={(name, query) => { setTool(name); navigate(1,query) }}/>
        </>)}
      {data && page !== 2 && <footer>
        <span>Input includes cached tokens. Output includes reasoning tokens.</span>
        {filtered.length > 0 && <span>Recorded activity · {dateSpan(filtered.at(-1)!.time, filtered[0].time)}</span>}
      </footer>}
    </main>
    {modal && <ImportDialog close={() => setModal(false)} save={save} commit={id => changeImport('commit',id)}/>}
    {selection && <PriceDetails prices={costs} selection={selection} overrides={overrides} update={updateRates} close={() => setSelection(undefined)}/>}
    {toast && <div className="toast" role="status">{toast}<button aria-label="Dismiss" onClick={() => setToast('')}><X size={16}/></button></div>}
  </>
}

createRoot(document.getElementById('root')!).render(<App/>)
