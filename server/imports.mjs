import Papa from 'papaparse'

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
  ['write', ['inputwcachewrite']],
  ['plain', ['inputwocachewrite']],
].flatMap(([key, names]) => names.map(name => [name, key])))

function fail(row, message) {
  throw new Error(`Row ${row}: ${message}`)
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
  const cursor = 'write' in item || 'plain' in item
  if (cursor && ('input' in item || !('write' in item && 'plain' in item && 'cached' in item))) {
    fail(row, 'For Cursor use both split input columns and Cache Read, without a separate input column.')
  }
  const cached = count(item.cached, 'cached', row, !cursor)
  // Cursor reports regular input, cache writes, and cache reads separately.
  const cacheWrite = count(cursor ? item.write : item.cacheWrite, 'cacheWrite', row, !cursor)
  const cacheWrite1h = count(item.cacheWrite1h, 'cacheWrite1h', row, true)
  const input = cursor
    ? cacheWrite + count(item.plain, 'uncached input', row) + cached
    : count(item.input, 'input', row)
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
  return {
    timestamp: timestamp(item.timestamp, row),
    tool: label(item.tool, 'tool', row, cursor ? 'Cursor' : undefined),
    model: label(item.model, 'model', row, 'Unknown'),
    input, output, cached, reasoning,
    ...(cacheWrite ? { cacheWrite } : {}),
    ...(cacheWrite1h ? { cacheWrite1h } : {}),
    session: label(item.session, 'session', row, ''),
  }
}

function parseCsv(text) {
  const { data, errors } = Papa.parse(text, { delimiter: ',', skipEmptyLines: true })
  if (errors.length) fail((errors[0].row ?? 0) + 1, 'Check CSV quoting.')
  if (!data.length) return []
  const keys = keysFor(data[0], 1)
  return data.slice(1).map((values, index) => {
    if (values.length !== keys.length) fail(index + 2, `Expected ${keys.length} CSV fields.`)
    return normalize(keys, values, index + 2)
  })
}

function parseJson(text) {
  let data
  try {
    data = JSON.parse(text)
  } catch (error) {
    const line = error.message.match(/\(line (\d+) column (\d+)\)$/)
    throw new Error(line ? `Invalid JSON at line ${line[1]}, column ${line[2]}.` : 'Invalid JSON syntax.')
  }
  const rows = Array.isArray(data) ? data : data?.records
  if (!Array.isArray(rows)) throw new Error('Use a JSON array or an object with a records array.')
  return rows.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail(index + 1, 'Expected a JSON object.')
    return normalize(keysFor(Object.keys(item), index + 1), Object.values(item), index + 1)
  })
}

export function parseImport(text, filename) {
  if (typeof text !== 'string' || !text.trim()) throw new Error('The file is empty.')
  text = text.replace(/^\uFEFF/, '')
  let records
  if (/\.csv$/i.test(filename)) records = parseCsv(text)
  else if (/\.json$/i.test(filename)) records = parseJson(text)
  else throw new Error('Choose a CSV or JSON file.')
  if (!records.length) throw new Error('Add at least one usage record.')
  let total = 0
  for (const record of records) {
    total += record.input + record.output
    if (!Number.isSafeInteger(total)) throw new Error('The token total is too large.')
  }
  return records
}
