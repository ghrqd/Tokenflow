import { useState } from 'react'
import { ChevronRight, CircleDollarSign, Pencil, RotateCcw } from 'lucide-react'
import { costLabel, dollars, rateFields, rateNote, validOverrides,
  type Estimate, type Costs, type Line, type Override, type Rate } from './pricing'
import { number } from './usage'
import { Modal } from './controls'
import { prettyModel } from './charts'

type Scope = { by: 'tool' | 'model', name: string }
export type Selection = Scope | 'all'
export function CostMetric({ estimate, open }: { estimate: Estimate, open: () => void }) {
  return <button className="card metric cost-metric" type="button" onClick={open} title="Review the API price calculation and adjust rates">
    <div className="metric-label"><span><CircleDollarSign size={19}/></span>Est. API cost</div>
    <div className="metric-number">{costLabel(estimate)}</div>
    <div className="metric-note">{estimate.missing ? (estimate.priced ? 'Partial estimate' : 'Set rates') : 'View pricing'}<ChevronRight size={13}/></div>
  </button>
}

export function CostCell({ estimate, open }: { estimate: Estimate, open: () => void }) {
  const note = rateNote(estimate)
  return <td className="cost-cell" onClick={e => e.stopPropagation()}>
    <button title={'Review API rates' + (note ? ' · ' + note : '')} onClick={open}>
      {estimate.priced ? costLabel(estimate) : 'Set rates'}
      {note && estimate.priced > 0 && <small>{note}</small>}
    </button>
  </td>
}

type Update = (overrides: Override[]) => Promise<void>
const labels = { input:'Input', cached:'Cache reads', output:'Output', write:'Cache writes', write1h:'1h writes' }

function EditRates({ line, overrides, update, back }: { line: Line, overrides: Override[], update: Update, back: () => void }) {
  const { tool, model } = line
  const rate = line.price
  const [values, setValues] = useState(() =>
    Object.fromEntries(rateFields.map(k => [k, rate ? String(rate[k]) : ''])))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const others = overrides.filter(o => o.tool !== tool || o.model !== model)
  async function apply(reset = false) {
    const input = Number(values.input)
    const write = values.write ? Number(values.write) : input
    const custom: Rate = { input, cached: Number(values.cached), output: Number(values.output),
      write, write1h: values.write1h ? Number(values.write1h) : write }
    const next = reset ? others : [...others,{tool, model, rate:custom}]
    if (!validOverrides(next)) return setError('Enter a nonnegative price up to $1,000,000 per million tokens.')
    setBusy(true)
    try {
      await update(next)
      back()
    } catch {
      setError('The rates could not be saved. Check the local data folder.')
      setBusy(false)
    }
  }
  return <form className="rate-editor" onSubmit={e => { e.preventDefault(); void apply() }}>
    <p><b>{tool} · {model}</b></p>
    <p>Enter USD per million tokens. Custom rates replace all context tiers for this tool and model on this computer.</p>
    <div className="rate-inputs">{rateFields.map(field =>
      <label key={field}>{labels[field]}<input type="number" min="0" max="1000000" step="any"
        required={field !== 'write' && field !== 'write1h'}
        placeholder={field === 'write' ? 'Same as input' : field === 'write1h' ? 'Same as writes' : '0.00'}
        value={values[field]} onChange={e => setValues({...values, [field]:e.target.value})}/></label>)}
    </div>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="actions">
      {others.length < overrides.length && <button type="button" className="text-button" disabled={busy} onClick={() => apply(true)}><RotateCcw size={14}/>Reset rates</button>}
      <button className="button" type="button" disabled={busy} onClick={back}>Cancel</button>
      <button className="button primary" disabled={busy}>Save rates</button>
    </div>
  </form>
}

const rateDisplay = (n: number | undefined) => n == null ? '—' : '$' + n
export function PriceDetails({ prices, selection, overrides, update, close }: {
  prices: Costs, selection: Selection, overrides: Override[], update: Update, close: () => void
}) {
  const [edit, setEdit] = useState<Line>()
  const overview = selection === 'all'
  const sum = overview ? prices.total : prices[selection.by].get(selection.name)
  const lines = prices.lines.filter(l => overview || l[selection.by] === selection.name)
  return <Modal title={edit ? 'Custom rates' : 'Estimated API cost'} close={close}>
    {edit ? <EditRates line={edit} overrides={overrides} update={update} back={() => setEdit(undefined)}/> :
    sum && <div className="cost-details">
      <div className="cost-results">
        <div><span>{overview ? 'Selected usage' : selection.name}</span><strong>{costLabel(sum)}</strong></div>
        {([['Uncached input',sum.uncached],['Cache reads',sum.reads],['Cache writes',sum.creation],['Output',sum.output]] as const).map(([name, amount]) =>
          <div key={name}><span>{name}</span><b>{sum.priced ? dollars(amount) : '—'}</b></div>)}
      </div>
      {!!sum.missing && <p className="caution">{number(sum.missing)} tokens have no matching price and are excluded. Set a rate below to include them.</p>}
      <div className="cost-heading"><b>Model rates</b><span>USD per million tokens</span></div>
      <div className="rate-list">
        <table><thead><tr><th>Tool and model</th><th>Input</th><th>Cache read</th><th>Write</th><th>Output</th><th>Est. cost</th><th aria-label="Edit"/></tr></thead>
          <tbody>{lines.map((l,i) => <tr key={i}>
            <td><b>{prettyModel(l.model)}</b><small>{l.tool}
              {l.price?.proxy ? ' · Qwen Plus estimate' : ''}
              {l.price?.provider === 'Custom' ? ' · Custom' : ''}
              {l.price?.above ? ' · Over ' + number(l.price.above) : ''}
            </small></td>
            <td>{rateDisplay(l.price?.input)}</td><td>{rateDisplay(l.price?.cached)}</td>
            <td>{rateDisplay(l.price?.write)}{l.hour > 0 && <small>1h {rateDisplay(l.price?.write1h)}</small>}</td>
            <td>{rateDisplay(l.price?.output)}</td><td className="strong">{costLabel(l.estimate)}</td>
            <td><button className="icon-button" aria-label={'Edit rates for ' + l.tool + ' ' + l.model}
              title="Set custom rates" onClick={() => setEdit(l)}><Pencil size={14}/></button></td>
          </tr>)}</tbody>
        </table>
      </div>
      <p>Standard text API rates as of Dec 27, 2026. Each record uses its own input length, including cache hits. Reads and writes are priced separately from the remaining input. Output includes reasoning.</p>
      {sum.proxy && <p>Qwen 3.5 and 3.6 without a variant use Qwen Plus Global rates (US). Only recorded cache hits receive the discount.</p>}
      <p>Actual charges can differ. This estimate excludes subscriptions, service tier adjustments, tool calls and cache storage. Totals use unrounded amounts.</p>
    </div>}
  </Modal>
}
