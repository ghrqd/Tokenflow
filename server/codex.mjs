import { hash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createZstdDecompress } from 'node:zlib'
import { fingerprint, loadIndex, saveIndex } from './codex-cache.mjs'

// Keep only the extracted usage, never conversation text or raw JSONL lines.
const cache = new Map()
const savedKeys = new Map()

function usage(value) {
  const natural = n => Number.isSafeInteger(n) && n >= 0
  if (!natural(value?.input_tokens) || !natural(value.output_tokens) ||
      !natural(value.input_tokens + value.output_tokens)) return null
  return {
    input: value.input_tokens,
    output: value.output_tokens,
    cached: natural(value.cached_input_tokens) ? value.cached_input_tokens : 0,
    cacheWrite: natural(value.cache_write_input_tokens) ? value.cache_write_input_tokens : 0,
    reasoning: natural(value.reasoning_output_tokens) ? value.reasoning_output_tokens : 0,
  }
}

function combine(a, b, sign) {
  return {
    input: a.input + sign * b.input,
    output: a.output + sign * b.output,
    cached: a.cached + sign * b.cached,
    cacheWrite: a.cacheWrite + sign * b.cacheWrite,
    reasoning: a.reasoning + sign * b.reasoning,
  }
}

function opaqueId(value) {
  return hash('sha256', 'Codex/' + value, 'hex').slice(0, 20)
}

// Codex puts the event type and event_msg subtype at the start of the line.
const relevant = line => /"(session_meta|turn_context|token_count)"/.test(line.toString('latin1', 0, 256))

async function parseRollout(path) {
  const records = []
  let session = opaqueId(basename(path))
  let model = 'Unknown'
  let previous = null
  let metadataSeen = false
  let fork = false
  let resumed = false
  let created = 0
  let historyStart = 0
  let malformed = 0

  function consume(line) {
    if (!relevant(line)) return
    let event
    try {
      event = JSON.parse(line.toString('utf8'))
    } catch {
      malformed++
      return
    }
    const payload = event?.payload
    if (!payload) return
    // A fork may include a copy of the parent's session_meta after its own.
    const firstMeta = event.type === 'session_meta' && !metadataSeen
    if (firstMeta) {
      metadataSeen = true
      if (typeof payload.id === 'string' && payload.id) session = opaqueId(payload.id)
      fork = Boolean(payload.forked_from_id || payload.parent_thread_id)
      resumed = event.ordinal > 0
      created = Date.parse(payload.timestamp ?? event.timestamp)
      historyStart = payload.subagent_history_start_ordinal ?? 0
    }
    if (event.type === 'turn_context' || firstMeta) {
      if (typeof payload.model === 'string' && payload.model.trim()) model = payload.model.trim().slice(0, 160)
      return
    }
    if (event.type !== 'event_msg' || payload.type !== 'token_count' || !payload.info) return
    const time = typeof event.timestamp === 'string' ? Date.parse(event.timestamp) : NaN
    const total = usage(payload.info.total_token_usage)
    const last = usage(payload.info.last_token_usage)
    if (!Number.isFinite(time) || (!total && !last)) {
      malformed++
      return
    }

    // Rate-limit updates repeat the previous usage. Count only the increase
    // in the session counters, falling back to last usage after a reset.
    let counts = total ?? last
    if (total && previous) {
      const delta = combine(total, previous, -1)
      counts = delta.input < 0 || delta.output < 0 ? last ?? total : delta
    }
    previous = total ?? (previous ? combine(previous, last, 1) : last)
    if (fork && (event.ordinal < historyStart || time < created)) return
    if (!counts.input && !counts.output) return
    // A resumed file can start with a lifetime counter from an older rollout.
    if ((fork || resumed) && !records.length && last && (last.input || last.output)) counts = last

    const { input, output, reasoning } = counts
    const cached = Math.max(0, Math.min(input, counts.cached))
    // Both reads and writes are subsets of input. The rollout counter
    // records total writes but does not distinguish retention periods.
    const cacheWrite = Math.max(0, Math.min(input - cached, counts.cacheWrite))
    records.push({
      timestamp: new Date(time).toISOString(),
      tool: 'Codex', model, input, output, cached,
      ...(cacheWrite && { cacheWrite }),
      reasoning: Math.max(0, Math.min(output, reasoning)),
      session,
    })
  }

  // Codex compresses older JSONL rollouts with Zstandard.
  const stream = createReadStream(path, { highWaterMark: 1024 * 1024 })
  const chunks = source => readLines(source, consume)
  if (path.endsWith('.zst')) {
    await pipeline(stream, createZstdDecompress({ chunkSize: 512 * 1024 }), chunks)
  } else {
    await chunks(stream)
  }
  return { session, records, malformed }
}

async function readLines(source, consume) {
  // Read bounded chunks instead of loading whole multimillion-token files.
  // A single image or tool result can span many chunks. Discard it as soon
  // as the header confirms it contains no usage metadata.
  const pieces = []
  let skip = false
  for await (const chunk of source) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      if (end === -1) {
        const part = chunk.subarray(start)
        if (!pieces.length && part.length >= 256 && !relevant(part)) skip = true
        if (!skip) pieces.push(part)
        break
      }
      const part = chunk.subarray(start, end)
      if (!skip) consume(pieces.length ? Buffer.concat([...pieces, part]) : part)
      skip = false
      pieces.length = 0
      start = end + 1
    }
  }
  if (pieces.length) consume(Buffer.concat(pieces))
}

export async function readCodex(home = homedir(), cacheDir) {
  const root = resolve(home, '.codex')
  const seen = new Set()
  const sessions = new Map()
  let unreadable = 0
  let malformed = 0
  let files = 0

  async function scan(dir) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      if (error.code !== 'ENOENT') unreadable++
      return
    }
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        await scan(path)
      } else if (entry.isFile() && /\.jsonl(?:\.zst)?$/.test(entry.name)) {
        seen.add(path)
      }
    }
  }

  // Read the compact disk index only on process startup. Always enumerate
  // and stat the real sources before allowing any cached data into totals.
  const restore = cacheDir && !savedKeys.has(cacheDir) ? loadIndex(cacheDir) : undefined
  await Promise.all([scan(join(root, 'sessions')), scan(join(root, 'archived_sessions'))])
  const disk = await restore
  const current = new Map()

  // Share the iterator so only a few streams decompress concurrently.
  const paths = seen.values()
  async function load() {
    for (const path of paths) {
      let file = cache.get(path)
      try {
        const key = fingerprint(path, await stat(path))
        if (file?.key !== key) {
          const data = disk?.get(key) ?? await parseRollout(path)
          file = { root, key, ...data }
          cache.set(path, file)
        }
        if (cacheDir) current.set(key, file)
      } catch {
        cache.delete(path)
        unreadable++
        continue
      }
      files++
      malformed += file.malformed
      // Archived copies and resumed files can share a session ID. Merge
      // distinct events without discarding the continuation of an older log.
      const existing = sessions.get(file.session)
      if (!existing) {
        sessions.set(file.session, file.records)
      } else {
        const key = r => [r.timestamp, r.input, r.output].join('/')
        const known = new Set(existing.map(key))
        sessions.set(file.session, existing.concat(file.records.filter(r => !known.has(key(r)))))
      }
    }
  }
  await Promise.all([load(), load(), load()])
  for (const [path, file] of cache) {
    if (file.root === root && !seen.has(path)) cache.delete(path)
  }
  if (cacheDir) {
    const previous = disk ?? savedKeys.get(cacheDir)
    if ((previous.size === current.size && [...current.keys()].every(key => previous.has(key))) ||
        await saveIndex(cacheDir, current)) savedKeys.set(cacheDir, new Set(current.keys()))
  }
  const warnings = []
  if (unreadable) warnings.push('Could not read one or more Codex session logs.')
  if (malformed) warnings.push(`Skipped ${malformed} incomplete or invalid Codex log ${malformed === 1 ? 'entry' : 'entries'}.`)
  const records = [...sessions.values()].flat().sort((a, b) => a.timestamp.localeCompare(b.timestamp))
  return { records, files, warnings }
}
