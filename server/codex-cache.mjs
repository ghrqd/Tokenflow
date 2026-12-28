import { hash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { zstdCompress, zstdDecompress } from 'node:zlib'

// Bump when the extraction rules or stored record format change.
const version = 1
const name = 'codex-usage.zst'
const limit = 128 * 1024 * 1024
const compress = promisify(zstdCompress)
const decompress = promisify(zstdDecompress)

export function fingerprint(path, info) {
  return hash('sha256', JSON.stringify([path, info.size, info.mtimeMs, info.ctimeMs]), 'hex')
}

const natural = n => Number.isSafeInteger(n) && n >= 0

// The cache is disposable. Reconstruct only known fields and fall back to
// the source logs on corruption. Never derive filesystem paths from its data.
export async function loadIndex(directory) {
  try {
    const path = join(directory, name)
    if ((await stat(path)).size > limit) return new Map()
    const bytes = await decompress(await readFile(path), { maxOutputLength: limit })
    const data = JSON.parse(bytes.toString('utf8'))
    if (data?.version !== version || !Array.isArray(data.files)) return new Map()
    const index = new Map()
    for (const [key, session, malformed, rows] of data.files) {
      if (typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key) ||
          typeof session !== 'string' || !/^[0-9a-f]{20}$/.test(session) ||
          !natural(malformed) || !Array.isArray(rows)) return new Map()
      const records = []
      for (const [timestamp, model, input, output, cached, reasoning, cacheWrite] of rows) {
        if (typeof timestamp !== 'string' || timestamp.length > 27 || !Number.isFinite(Date.parse(timestamp)) ||
            typeof model !== 'string' || !model.length || model.length > 160 ||
            ![input, output, cached, reasoning, cacheWrite, input + output].every(natural) ||
            cached + cacheWrite > input || reasoning > output) return new Map()
        records.push({
          timestamp, tool: 'Codex', model, input, output, cached,
          ...(cacheWrite && { cacheWrite }), reasoning, session,
        })
      }
      index.set(key, { session, malformed, records })
    }
    return index
  } catch {
    return new Map()
  }
}

export async function saveIndex(directory, entries) {
  const path = join(directory, name)
  const temp = path + '.' + randomUUID() + '.tmp'
  try {
    // A fresh index of active fingerprints prunes removed and replaced files.
    const files = []
    for (const [key, { session, malformed, records }] of entries) {
      files.push([key, session, malformed, records.map(r =>
        [r.timestamp, r.model, r.input, r.output, r.cached, r.reasoning, r.cacheWrite ?? 0])])
    }
    const bytes = Buffer.from(JSON.stringify({ version, files }))
    if (bytes.length > limit) return false
    const packed = await compress(bytes)
    await mkdir(directory, { recursive: true })
    await writeFile(temp, packed, { flag: 'wx', mode: 0o600 })
    await rename(temp, path)
    return true
  } catch {
    await unlink(temp).catch(() => {})
    return false
  }
}
