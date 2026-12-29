import { randomUUID } from 'node:crypto'
import { mkdir, readdir, unlink } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { readCodex } from './codex.mjs'
import { checkLocalPath, readLimited, writeLocal } from './files.mjs'
import { readClaude, readGemini } from './tools.mjs'
import { parseImport } from './imports.mjs'
import { isNativeModel } from './models.mjs'

const readers = [
  ['Codex', readCodex], ['Claude Code', readClaude], ['Gemini CLI', readGemini],
]

// CSV rows can grow when normalized to named JSON fields.
const storedLimit = 256 * 1024 ** 2
function displayName(value) {
  const name = win32.basename(value)
  if (!name || name.length > 255 || /[:\p{Cc}\p{Cf}]/u.test(name)) return 'Usage import'
  return name
}

// Local readers return the same immutable row objects for unchanged logs.
// Always send current metadata, but only serialize the history when needed.
export function createRendererScan(store) {
  let previous, revision = 0
  return async function scan(knownRevision) {
    const { records, ...metadata } = await store.scan()
    const unchanged = previous?.length === records.length && records.every((row, i) => row === previous[i])
    if (!unchanged) revision++
    previous = records
    return JSON.stringify({ ...metadata, revision, records: unchanged && knownRevision === revision ? undefined : records })
  }
}

function summarize(records) {
  return {
    count: records.length,
    tokens: records.reduce((sum, row) => sum + row.input + row.output, 0),
    tools: Array.from(new Set(records.map(row => row.tool))),
  }
}

// Use multiplicities so two identical rows within a single export still count.
// When exports overlap we only take rows beyond the previous maximum.
export function addUnique(existing, records) {
  const added = []
  const seen = new Map()
  for (const row of records) {
    const { timestamp, tool, model, input, output, cached, reasoning, session, cacheWrite = 0, cacheWrite1h = 0 } = row
    const key = JSON.stringify([timestamp, tool, model, input, output, cached, reasoning, session, cacheWrite, cacheWrite1h])
    const occurrence = (seen.get(key) ?? 0) + 1
    seen.set(key, occurrence)
    if ((existing.get(key) ?? 0) < occurrence) {
      existing.set(key, occurrence)
      added.push(row)
    }
  }
  return added
}

export class UsageStore {
  constructor(directory, home, cacheDir) {
    this.directory = directory
    this.home = home
    this.cacheDir = cacheDir
    this.index = new Map()
    this.imports = []
    this.pending = null
  }

  async scan() {
    const local = await Promise.all(readers.map(async ([tool, read]) => {
      try {
        // Filter after extraction so cumulative counters, revisions and cached
        // logs are treated the same as fresh scans.
        const result = await read(this.home, this.cacheDir)
        const records = result.records.filter(isNativeModel)
        return { tool, ...result, records, skipped: result.records.length - records.length }
      } catch {
        return { tool, files: 0, warnings: ['Could not read local usage logs.'], records: [], skipped: 0 }
      }
    }))
    const records = local.flatMap(item => item.records)
    const sources = local.map(({ tool, files, warnings, records, skipped }) =>
      ({ tool, files, warnings, skipped, ...summarize(records) }))
    const warnings = []
    const files = []
    try {
      await checkLocalPath(this.directory, { allowMissing: true })
      await mkdir(this.directory, { recursive: true })
      for (const name of await readdir(this.directory)) {
        if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/i.test(name)) continue
        try {
          const text = (await readLimited(join(this.directory, name), storedLimit)).toString('utf8')
          const { added, filename } = JSON.parse(text)
          if (typeof filename !== 'string' || !Number.isSafeInteger(added) || !Number.isFinite(+new Date(added))) throw Error()
          files.push({ id: name.slice(0, -5), filename: displayName(filename), added, ...parseImport(text, name) })
        } catch {
          warnings.push('An imported file could not be read. Its usage is excluded.')
        }
      }
    } catch {
      warnings.push('The imported data folder is unavailable.')
    }

    const index = new Map()
    if (files.length) addUnique(index, records)
    const imports = files.sort((a, b) => a.added - b.added).map(({ records: rows, ...item }) => {
      const fresh = addUnique(index, rows)
      for (const record of fresh) records.push(record)
      return { ...item, ...summarize(fresh), duplicates: rows.length - fresh.length }
    })
    this.index = index
    this.imports = imports
    this.records = records
    return { records, sources, imports, warnings, scanned: Date.now() }
  }

  preview(text, filename) {
    this.pending = null
    const { records, skipped } = parseImport(text, filename)
    filename = displayName(filename)
    if (!this.index.size && this.records?.length) addUnique(this.index, this.records)
    const fresh = addUnique(new Map(this.index), records)
    const existing = new Set(this.records?.map(row => row.tool))
    const id = randomUUID()
    if (fresh.length) this.pending = { id, filename, records }
    return {
      id, filename, skipped, ...summarize(fresh),
      duplicates: records.length - fresh.length,
      overlap: [...new Set(fresh.map(row => row.tool))].filter(tool => existing.has(tool)),
    }
  }

  async commit(id) {
    if (!this.pending || this.pending.id !== id) throw Error('Select the file again.')
    const { filename, records } = this.pending
    this.pending = null
    const file = join(this.directory, id + '.json')
    const data = JSON.stringify({ filename, added: Date.now(), records })
    if (Buffer.byteLength(data) > storedLimit) throw Error('Import too large.')
    await writeLocal(file, data)
  }

  async remove(id) {
    if (!this.imports.some(item => item.id === id)) throw Error('Import not found.')
    const file = join(this.directory, id + '.json')
    await checkLocalPath(file)
    await unlink(file)
  }
}
