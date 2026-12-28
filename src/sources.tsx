import { useState } from 'react'
import { AlertCircle, ArrowDownToLine, Check, Database, FileSpreadsheet, HardDrive, LoaderCircle, Trash2, Upload } from 'lucide-react'
import { Modal, ToolIcon } from './controls'
import { fullDate, number, template, type Preview, type Snapshot } from './usage'

const paths: Record<string,string> = {
  Codex: '~/.codex/sessions and ~/.codex/archived_sessions',
  'Claude Code': '~/.claude/projects',
  'Gemini CLI': '~/.gemini/tmp',
}

function SkippedRows({ count }: { count: number }) {
  if (!count) return null
  return <small>Skipped {number(count)} {count === 1 ? 'row' : 'rows'} without a supported tool and model pair.</small>
}

export function Sources({ data, remove, open }: {
  data: Snapshot, remove: (id: string) => Promise<void>, open: () => void
}) {
  const [target,setTarget] = useState('')
  const selection = data.imports.find(i => i.id === target)
  return <div className="sources">
    <section className="card">
      <div className="source-title"><HardDrive size={19}/><h2>Local tools</h2></div>
      {data.sources.map(s => <div className="source" key={s.tool}>
        <ToolIcon name={s.tool} size={30}/>
        <div className="stretch"><strong>{s.tool}</strong><small>{paths[s.tool]}</small>
          <SkippedRows count={s.skipped}/>
          {s.warnings.map(w => <small key={w} className="caution">{w}</small>)}
        </div>
        <div className="source-figures">{s.count ? <>{number(s.tokens)} tokens<small>{number(s.count)} records</small></> :
          <span>{s.files ? 'No supported usage' : 'No logs found'}</span>}</div>
        <div className={'tag' + (s.count ? ' good' : '')}>{s.count ? <Check size={14}/> : null}{s.files ? s.files + (s.files===1?' file':' files') : 'Unavailable'}</div>
      </div>)}
    </section>
    <section className="card">
      <div className="source-title"><Database size={19}/><h2>Imported files</h2>
        <button className="button small" onClick={open}><Upload size={15}/>Import data</button>
      </div>
      {data.imports.map(i => <div className="source" key={i.id}>
        <FileSpreadsheet size={25}/>
        <div className="stretch"><strong>{i.filename}</strong>
          <small>Added {fullDate(i.added)} · {i.tools.join(', ') || 'No unique supported rows'}{i.duplicates ? ' · ' + number(i.duplicates) + ' overlapping rows' : ''}</small>
          <SkippedRows count={i.skipped}/>
        </div>
        <div className="source-figures">{number(i.tokens)} tokens<small>{number(i.count)} records</small></div>
        <button className="icon-button" aria-label={'Remove ' + i.filename} title="Remove import" onClick={() => setTarget(i.id)}><Trash2 size={17}/></button>
      </div>)}
      {!data.imports.length && <p>Import Codex, Claude Code or Gemini CLI usage from a CSV or JSON file.</p>}
    </section>
    <p className="footnote">Tokenflow scans local CLI logs on launch and every minute. It stores imported usage on this computer. No account or API key is required.</p>
    {selection && <Modal title="Remove import?" close={() => setTarget('')}>
      <p>Remove <b>{selection.filename}</b> from Tokenflow? The original file will stay on your computer.</p>
      <div className="actions"><button className="button" onClick={() => setTarget('')}>Cancel</button>
        <button className="button danger" onClick={() => { setTarget(''); void remove(target) }}>Remove import</button></div>
    </Modal>}
  </div>
}

export function ImportDialog({ close, save, commit }: {
  close: () => void, save: (type:'template', value: string) => void, commit: (id:string) => Promise<boolean>
}) {
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  async function choose() {
    setLoading(true)
    setError('')
    try {
      const file = await window.tokenflow.preview()
      if (file) {
        setPreview(undefined)
        if ('error' in file) setError(file.error)
        else setPreview(file)
      }
    } catch {
      setError('Unable to open this file. Please try again.')
    } finally { setLoading(false) }
  }
  async function add() {
    if (!preview?.count) return
    setLoading(true)
    if (await commit(preview.id)) return close()
    setLoading(false)
    setPreview(undefined)
    setError('Could not save this import. Check the data sources and try again.')
  }
  return <Modal title="Import usage data" close={() => { if (!loading) close() }}>
    {preview ? <>
      <div className="preview">
        <FileSpreadsheet size={23}/><div className="stretch"><strong>{preview.filename}</strong>
        <small>{preview.tools.join(', ') || (preview.duplicates ? 'All supported records already present' : 'No supported records')}</small>
        <SkippedRows count={preview.skipped}/></div>
      </div>
      <div className="totals">
        <span>New records <b>{number(preview.count)}</b></span>
        <span>New tokens <b>{number(preview.tokens)}</b></span>
        <span>Exact matches skipped <b>{number(preview.duplicates)}</b></span>
      </div>
      {!!preview.overlap.length && <p className="caution">You already have usage for {preview.overlap.join(', ')}. Check the dates for overlap. Tokenflow removes exact duplicates only.</p>}
    </> : <>
      <p>Choose a CSV file or JSON array up to 32 MB. Tokenflow skips rows with missing, unsupported or mismatched tools and models.</p>
      <div className="schema">
        <strong>Required fields</strong><code>timestamp, tool, model, input, output</code>
        <strong>Optional fields</strong><code>cached, reasoning, session, cacheWrite, cacheWrite1h</code>
        <strong>Example tool and model pairs</strong>
        <code>Codex, gpt-5.4<br/>Claude Code, claude-sonnet-4-5<br/>Gemini CLI, gemini-2.5-flash</code>
      </div>
      <p>Use one row per request with an ISO timestamp or YYYY-MM-DD. Include cache reads and writes in input, and reasoning in output.</p>
      <button className="text-button" onClick={() => save('template',template + '\r\n')}><ArrowDownToLine size={16}/>Download CSV template</button>
    </>}
    {error && <p role="alert" className="error"><AlertCircle size={17}/>{error}</p>}
    <div className="actions">
      <button className="button" disabled={loading} onClick={preview ? choose : close}>{preview ? 'Choose another file' : 'Cancel'}</button>
      <button className="button primary" disabled={loading || (preview && !preview.count)} onClick={preview ? add : choose}>
        {loading ? <LoaderCircle size={16} className="spin"/> : <Upload size={16}/>}{preview ? 'Import records' : 'Choose file'}
      </button>
    </div>
  </Modal>
}
