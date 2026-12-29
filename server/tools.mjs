import { hash } from 'node:crypto'
import { lstat, open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fingerprint } from './codex-cache.mjs'
import { readLimited } from './files.mjs'
import { logFiles, logLines } from './logs.mjs'
import { logModel } from './models.mjs'

const count = (n = 0) => Number.isSafeInteger(n) && n >= 0 ? n : NaN
const cache = new Map()
const readError = 'Could not read one or more session logs.'

// Only the old Gemini format requires loading a whole conversation at once.
async function* rows(file, warnings) {
  if (file.endsWith('.json')) {
    yield JSON.parse((await readLimited(file, 128 * 1024 * 1024)).toString('utf8'))
    return
  }
  const handle = await open(file, 'r')
  try {
    const stream = handle.createReadStream({ autoClose: false })
    for await (const bytes of logLines(stream, () => warnings.add('Skipped oversized session log entries.'))) {
      const line = bytes.toString('utf8')
      if (!line.trim()) continue
      try {
        yield JSON.parse(line)
      } catch {
        warnings.add('Skipped incomplete or unreadable log entries.')
      }
    }
  } finally {
    await handle.close()
  }
}

async function parseLog(tool, file, processLog) {
  const warnings = new Set()
  const records = new Map()
  let lastSession, sessionHash

  function add(id, timestamp, session, model, { input, output, cached, reasoning, cacheWrite = 0, cacheWrite1h = 0 }) {
    const date = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN
    if (!Number.isFinite(date) || !Number.isSafeInteger(input + output) ||
        ![input, output, cached, reasoning, cacheWrite, cacheWrite1h].every(n => Number.isSafeInteger(n) && n >= 0) ||
        cached + cacheWrite > input || cacheWrite1h > cacheWrite || reasoning > output) {
      warnings.add('Skipped entries with invalid timestamps or token counts.')
      return
    }
    if (!input && !output) return

    // Never pass through arbitrary log properties, paths or chat contents.
    const key = id && typeof id !== 'object' ? id : Symbol()
    const iso = new Date(date).toISOString()
    const previous = records.get(key)
    if (previous && previous.timestamp > iso) return
    if (session !== lastSession) {
      lastSession = session
      sessionHash = hash('sha256', tool + '/' + session, 'hex').slice(0, 20)
    }
    records.set(key, {
      timestamp: iso, tool,
      model: logModel(model),
      input, output, cached, reasoning,
      ...(cacheWrite && { cacheWrite }),
      ...(cacheWrite1h && { cacheWrite1h }),
      session: sessionHash,
    })
  }

  try {
    await processLog(file, rows(file, warnings), add)
    return { records, warnings, complete: true }
  } catch {
    // A read interrupted mid-file can still yield usable rows. Retry next scan.
    warnings.add(readError)
    return { records, warnings, complete: false }
  }
}

async function scan(tool, cwd, pattern, processLog) {
  let files = 0
  const warnings = new Set()
  const records = new Map()
  const previous = cache.get(cwd)
  const current = new Map()
  const onError = () => warnings.add('Could not open the session folder.')
  for await (const file of logFiles(cwd, pattern, onError, { chatsOnly: tool === 'Gemini CLI' })) {
    let key
    try {
      const info = await lstat(file)
      if (!info.isFile()) throw Error()
      key = fingerprint(file, info)
    } catch {
      warnings.add(readError)
      continue
    }
    files++
    const log = previous?.get(key) ?? await parseLog(tool, file, processLog)
    if (log.complete) current.set(key, log)
    for (const warning of log.warnings) warnings.add(warning)
    // Redo cross-file deduplication so removing a newer revision restores
    // the older one. Equal timestamps still favor the last file visited.
    for (const [id, row] of log.records) {
      const prior = records.get(id)
      if (!prior || prior.timestamp <= row.timestamp) records.set(id, row)
    }
  }
  // Only the latest set of normalized logs for this CLI root stays in memory.
  if (current.size) cache.set(cwd, current)
  else cache.delete(cwd)
  return { records: [...records.values()], files, warnings: [...warnings] }
}

export async function readClaude(home = homedir()) {
  return scan('Claude Code', join(home, '.claude', 'projects'), /\.jsonl$/, async (file, events, add) => {
    for await (const event of events) {
      const message = event?.message
      const usage = message?.usage
      if (event?.type !== 'assistant' || !usage || message.model === '<synthetic>') continue
      // A streamed response can repeat once for each content block, with a
      // provisional input count. Keep its final usage, including across copies.
      const cached = count(usage.cache_read_input_tokens)
      const cacheWrite1h = count(usage.cache_creation?.ephemeral_1h_input_tokens)
      const write5m = count(usage.cache_creation?.ephemeral_5m_input_tokens)
      // Claude separates cache creation from base input. Its total already
      // includes both retention periods, which have different API rates.
      const cacheWrite = count(usage.cache_creation_input_tokens ?? (cacheWrite1h + write5m))
      add(message.id || event.requestId || event.uuid, event.timestamp, event.sessionId || file, message.model, {
        input: count(usage.input_tokens) + cacheWrite + cached,
        output: count(usage.output_tokens), cached, cacheWrite, cacheWrite1h,
        reasoning: count(usage.reasoning_output_tokens),
      })
    }
  })
}

export async function readGemini(home = homedir()) {
  const cwd = join(home, '.gemini', 'tmp')
  return scan('Gemini CLI', cwd, /\.jsonl?$/, async (file, events, add) => {
    let session = file
    for await (const event of events) {
      const row = event?.$set ?? event
      session = row?.sessionId || session
      // Legacy JSON and checkpoints contain arrays. JSONL appends revisions
      // with the same message ID, including the final token metadata.
      for (const message of Array.isArray(row?.messages) ? row.messages : [row]) {
        const tokens = message?.tokens
        if (message?.type !== 'gemini' || !tokens) continue
        const reasoning = count(tokens.thoughts)
        add(message.id, message.timestamp, session, message.model, {
          input: count(tokens.input) + count(tokens.tool),
          output: count(tokens.output) + reasoning,
          cached: count(tokens.cached), reasoning,
        })
      }
    }
  })
}
