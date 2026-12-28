import { useEffect, useRef, useState, type ReactNode } from 'react'
import { CalendarDays, Check, ChevronDown, Grid2x2, X } from 'lucide-react'
import codex from '@lobehub/icons-static-svg/icons/codex-color.svg'
import claude from '@lobehub/icons-static-svg/icons/claude-color.svg'
import gemini from '@lobehub/icons-static-svg/icons/gemini-color.svg'
import cursor from '@lobehub/icons-static-svg/icons/cursor.svg'
import openai from '@lobehub/icons-static-svg/icons/openai.svg'
import grok from '@lobehub/icons-static-svg/icons/grok.svg'
import deepseek from '@lobehub/icons-static-svg/icons/deepseek-color.svg'
import mistral from '@lobehub/icons-static-svg/icons/mistral-color.svg'
import { localDate, midnight, shortDate, timeframes, type Range } from './usage'
import './timeframe.css'

const brands = new Map([
  ['codex', codex], ['claude code', claude], ['claude', claude], ['anthropic', claude],
  ['gemini cli', gemini], ['gemini', gemini],
  ['cursor', cursor], ['openai', openai], ['chatgpt', openai], ['grok', grok],
  ['deepseek', deepseek], ['mistral', mistral],
])
export function ToolIcon({ name, size = 24 }: { name: string, size?: number }) {
  const logo = brands.get(name.toLowerCase())
  return logo ? <img alt="" className="tool-icon" width={size} height={size} src={logo}/>
    : <span className="initial" style={{ width: size, height: size, fontSize: size * .57 }}>{name[0]?.toUpperCase()}</span>
}

type Choice = { label: string, value: string, icon?: ReactNode }
export function Dropdown({ label, value, choices, select, mini = false, placeholder }: {
  label: string, value: string, choices: Choice[], select: (value: string) => void, mini?: boolean, placeholder?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const menu = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const active = choices.find(c => c.value === value) ?? (placeholder ? undefined : choices[0])
  useEffect(() => {
    if (!open) return
    function outside(e: PointerEvent) {
      if (!menu.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  return <div className={'dropdown' + (mini ? ' mini' : '')} ref={menu}
    onBlur={e => { if (!menu.current?.contains(e.relatedTarget as Node)) setOpen(false) }}
    onKeyDown={e => {
      if (e.key === 'Escape') { setOpen(false); trigger.current?.focus() }
      if (['ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault()
        setOpen(true)
        const items = [...menu.current!.querySelectorAll<HTMLButtonElement>('.menu button')]
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        items[(index + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus()
      }
    }}>
    <button className="button select" aria-label={active ? label + ', ' + active.label : label}
      title={active ? undefined : label}
      aria-expanded={open} onClick={() => setOpen(!open)} ref={trigger}>
      {active ? <>{active.icon}<span>{active.label}</span></> : placeholder}<ChevronDown size={mini ? 14 : 16}/>
    </button>
    {open && <div className="menu" aria-label={label}>
      {choices.map(c => <button key={c.value} className={c.value === value ? 'current' : ''}
        onClick={() => { setOpen(false); trigger.current?.focus(); select(c.value) }}>
        {c.icon}<span>{c.label}</span>{c.value === value && <Check size={15}/>}
      </button>)}
    </div>}
  </div>
}

export function Modal({ title, close, children }: { title: string, close: () => void, children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={e => { e.preventDefault(); close() }}
    onClick={e => { if (e.target === ref.current) close() }}>
    <div className="modal-body">
      <div className="bar"><h2>{title}</h2><button className="icon-button" aria-label="Close" onClick={close}><X size={19}/></button></div>
      {children}
    </div>
  </dialog>
}

function CustomRange({ range, close, select }: { range: Range, close: () => void, select: (r: Range) => void }) {
  const [from, setFrom] = useState(range.from ?? localDate(midnight(Date.now(), -29)))
  const [to, setTo] = useState(range.to ?? localDate(Date.now()))
  return <Modal title="Custom date range" close={close}>
    <div className="date-inputs">
      <label>Start date<input type="date" min="0001-01-01" max={to} value={from} onChange={e => setFrom(e.target.value)}/></label>
      <label>End date<input type="date" min={from} max="9999-12-31" value={to} onChange={e => setTo(e.target.value)}/></label>
    </div>
    {from > to && <p className="error">The start date must be on or before the end date.</p>}
    <div className="actions"><button className="button" onClick={close}>Cancel</button>
      <button className="button primary" disabled={!from || !to || from > to || to.length > 10}
        onClick={() => { select({ label: 'Custom', from, to }); close() }}>Apply dates</button></div>
  </Modal>
}

export function Timeframes({ range, setRange }: { range: Range, setRange: (r: Range) => void }) {
  return <div className="timeframe-switcher" role="group" aria-label="Usage timeframe">
    {timeframes.map(label => <button key={label} aria-pressed={range.label === label}
      onClick={() => setRange({ label })}>{label}</button>)}
  </div>
}

export function Filters({ tools, tool, setTool, range, setRange }: {
  tools: string[], tool: string, setTool: (t: string) => void, range: Range, setRange: (r: Range) => void
}) {
  const [custom, setCustom] = useState(false)
  const dates = range.from && range.to ? [range.from, range.to].map(d => shortDate(Date.parse(d + 'T00:00:00'))).join(' – ') : ''
  return <>
    <Dropdown label="AI tool" value={tool} select={setTool}
      choices={[{ value: '', label: 'All tools', icon: <Grid2x2 size={16}/> },
        ...tools.map(name => ({ value: name, label: name, icon: <ToolIcon name={name} size={18}/> }))]}/>
    <Dropdown label="More date ranges" value={range.label} placeholder={<CalendarDays size={16}/>}
      select={value => value === 'Custom' ? setCustom(true) : setRange({ label: 'All time' })}
      choices={[
        { value: 'All time', label: 'All time', icon: <CalendarDays size={16}/> },
        { value: 'Custom', label: dates || 'Custom range…', icon: <CalendarDays size={16}/> },
      ]}/>
    {custom && <CustomRange range={range} close={() => setCustom(false)} select={setRange}/>}
  </>
}
