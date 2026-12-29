import { hash } from 'node:crypto'
import Papa from 'papaparse'
import { canonicalTool, isNativeModel } from './models.mjs'

// Only these messages may cross the IPC boundary. Keep input values out.
export class ImportError extends Error {}

// Headers are case-insensitive and may be camelCase, spaced or snake_case.
const aliases = new Map([
  ['timestamp', ['timestamp', 'date', 'datetime', 'time', 'createdat']],
  ['tool', ['tool', 'toolname', 'provider', 'source', 'app']],
  ['model', ['model', 'modelname', 'modelid']],
  ['input', ['input', 'inputtokens', 'prompttokens']],
  ['output', ['output', 'outputtokens', 'completiontokens']],
  ['cached', ['cached', 'cachedtokens', 'cachedinputtokens', 'cacheread', 'cachereadtokens']],
  ['cacheWrite', ['cachewrite', 'cachewritetokens', 'cachecreationinputtokens', 'cachewriteinputtokens']],
  ['cacheWrite1h', ['cachewrite1h', 'cachewrite1htokens']],
  ['reasoning', ['reasoning', 'reasoningtokens', 'reasoningoutputtokens']],
  ['session', ['session', 'sessionid', 'conversationid']],
  ['total', ['total', 'totaltokens']],
].flatMap(([key, names]) => names.map(name => [name, key])))

function fail(row, message) {
  throw new ImportError(`Row ${row}: ${message}`)
}

function keysFor(headers, row) {
  const seen = new Set()
  return headers.map(header => {
    const key = aliases.get(header.toLowerCase().replace(/[\s_()/-]/g, ''))
    if (key && seen.has(key)) fail(row, `Keep only one column for ${key}.`)
    seen.add(key)
    return key
  })
}

function count(value, name, row, optional = false) {
  if (optional && (value == null || (typeof value === 'string' && !value.trim()))) return 0
  if (typeof value === 'string' && /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value.trim())) {
    value = Number(value.replaceAll(',', ''))
  }
  if (!Number.isSafeInteger(value) || value < 0) {
    fail(row, `Enter a nonnegative whole number for ${name}.`)
  }
  return value
}

function label(value, name, row, fallback) {
  if (typeof value === 'string') value = value.trim()
  if ((value == null || value === '') && fallback !== undefined) return fallback
  if (typeof value !== 'string' || !value || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) {
    fail(row, `Enter ${name} as text (1–256 characters).`)
  }
  return value
}

const isoDateTime = /^\d{4}-\d{2}-\d{2}(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/i

function timestamp(value, row) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!isoDateTime.test(text)) fail(row, 'Use YYYY-MM-DD or an ISO timestamp.')
  // Check the calendar separately because JavaScript rolls February 30 into March.
  const date = text.slice(0, 10)
  const check = new Date(date + 'T00:00:00Z')
  if (!Number.isFinite(check.getTime()) || check.toISOString().slice(0, 10) !== date) {
    fail(row, 'Invalid calendar date.')
  }
  // Interpret a day as local midnight, even west of UTC.
  const instant = new Date(text.length === 10 ? date + 'T00:00:00' : text.replace(' ', 'T'))
  if (!Number.isFinite(instant.getTime())) fail(row, 'Invalid timestamp or time zone.')
  return instant.toISOString()
}

function normalize(keys, values, row) {
  const item = Object.create(null)
  keys.forEach((key, i) => { if (key) item[key] = values[i] })
  const tool = canonicalTool(label(item.tool, 'tool', row, ''))
  const model = label(item.model, 'model', row, '')
  if (!isNativeModel({ tool, model })) return null
  const cached = count(item.cached, 'cached', row, true)
  const cacheWrite = count(item.cacheWrite, 'cacheWrite', row, true)
  const cacheWrite1h = count(item.cacheWrite1h, 'cacheWrite1h', row, true)
  const input = count(item.input, 'input', row)
  const output = count(item.output, 'output', row)
  const reasoning = count(item.reasoning, 'reasoning', row, true)
  if (cached > input) fail(row, 'Cached tokens cannot exceed input tokens.')
  if (cached + cacheWrite > input) fail(row, 'Cache reads and writes cannot exceed total input.')
  if (cacheWrite1h > cacheWrite) fail(row, 'One-hour cache writes cannot exceed all cache writes.')
  if (reasoning > output) fail(row, 'Reasoning tokens cannot exceed output tokens.')
  if (!Number.isSafeInteger(input + output)) fail(row, 'Token count is too large.')
  if (item.total != null && item.total !== '' && count(item.total, 'total', row) !== input + output) {
    fail(row, 'Total tokens must equal input plus output.')
  }
  const session = label(item.session, 'session', row, '')
  return {
    timestamp: timestamp(item.timestamp, row),
    tool, model, input, output, cached, reasoning,
    ...(cacheWrite ? { cacheWrite } : {}),
    ...(cacheWrite1h ? { cacheWrite1h } : {}),
    // Tokenflow exports already contain 20-hex identifiers. Keep those stable
    // on reimport and never copy free-form session names into the dashboard.
    session: !session || /^[a-f0-9]{20}$/.test(session) ? session :
      hash('sha256', 'import/' + tool + '/' + session, 'hex').slice(0, 20),
  }
}

function parseCsv(text) {
  // Drop unused columns as each row arrives instead of retaining another
  // in-memory table with all the source fields during normalization.
  const rows = []
  let keys
  Papa.parse(text, {
    delimiter: ',', skipEmptyLines: true,
    step({ data, errors }) {
      const row = keys ? rows.length + 2 : 1
      if (errors.length) fail(row, 'Check CSV quoting.')
      if (!keys) {
        keys = keysFor(data, 1)
        return
      }
      if (data.length !== keys.length) fail(row, `Expected ${keys.length} CSV fields.`)
      rows.push(normalize(keys, data, row))
    },
  })
  return rows
}

function parseJson(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch (error) {
    const line = error.message.match(/\(line (\d+) column (\d+)\)$/)
    throw new ImportError(line ? `Invalid JSON at line ${line[1]}, column ${line[2]}.` : 'Invalid JSON syntax.')
  }
  const rows = Array.isArray(data) ? data : data?.records
  if (!Array.isArray(rows)) throw new ImportError('Use a JSON array or an object with a records array.')
  return rows.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(index + 1, 'Expected a JSON object.')
    return normalize(keysFor(Object.keys(item), index + 1), Object.values(item), index + 1)
  })
}

export function parseImport(text, filename) {
  if (typeof text !== 'string' || !text.trim()) throw new ImportError('The file is empty.')
  text = text.replace(/^\uFEFF/, '')
  let rows
  if (/\.csv$/i.test(filename)) rows = parseCsv(text)
  else if (/\.json$/i.test(filename)) rows = parseJson(text)
  else throw new ImportError('Choose a CSV or JSON file.')
  if (!rows.length) throw new ImportError('Add at least one usage record.')
  const records = rows.filter(Boolean)
  let total = 0
  for (const record of records) {
    total += record.input + record.output
    if (!Number.isSafeInteger(total)) throw new ImportError('The token total is too large.')
  }
  return { records, skipped: rows.length - records.length }
}
