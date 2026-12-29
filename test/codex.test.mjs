import assert from 'node:assert/strict'
import fs from 'node:fs'
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { readCodex } from '../server/codex.mjs'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'tokenflow-codex-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const active = join(home, '.codex', 'sessions', '2026', '01', '10')
  const archive = join(home, '.codex', 'archived_sessions')
  await mkdir(active, { recursive: true })
  await mkdir(archive, { recursive: true })
  return { home, path: join(active, 'rollout.jsonl'), archive: join(archive, 'copy.jsonl') }
}

const at = n => new Date(Date.UTC(2026, 0, 10, 0, n)).toISOString()
const line = (ordinal, type, payload) => JSON.stringify({ timestamp: at(ordinal), ordinal, type, payload }) + '\n'
const meta = (id, extra = {}) => line(0, 'session_meta', { id, ...extra })
const context = model => line(1, 'turn_context', { model })
const usage = (input_tokens, output_tokens, cached_input_tokens, reasoning_output_tokens) =>
  ({ input_tokens, output_tokens, cached_input_tokens, reasoning_output_tokens })
const count = (n, total_token_usage, last_token_usage) =>
  line(n, 'event_msg', { type: 'token_count', info: { total_token_usage, last_token_usage } })

test('counts only deltas, keeps subsets within totals and deduplicates archived copies', async t => {
  const { home, path, archive } = await fixture(t)
  const first = usage(100, 15, 80, 6)
  const start = meta('private-session', { cwd: 'private-directory' }) + context('model-a')
    + line(1, 'event_msg', { type: 'token_count', info: null })
    + count(2, first, first)
  await writeFile(archive, start)
  await writeFile(path, start + count(3, first, first) + context('model-b')
    + count(4, usage(140, 20, 110, 10), usage(40, 5, 30, 4)))
  const result = await readCodex(home)
  assert.equal(result.files, 2)
  assert.deepEqual(result.warnings, [])
  assert.doesNotMatch(JSON.stringify(result), /private-/)
  const session = result.records[0].session
  assert.deepEqual(result.records, [
    { timestamp: at(2), tool: 'Codex', model: 'model-a', input: 100, output: 15, cached: 80, reasoning: 6, session },
    { timestamp: at(4), tool: 'Codex', model: 'model-b', input: 40, output: 5, cached: 30, reasoning: 4, session },
  ])
})

test('skips inherited fork history and retains separate child sessions', async t => {
  const { home, path, archive } = await fixture(t)
  const parent = meta('parent') + context('model') + count(2, usage(15, 8))
  await writeFile(archive, parent)
  await writeFile(path,
    meta('child', { forked_from_id: 'parent', subagent_history_start_ordinal: 4 })
    + parent + count(4, usage(50, 18), usage(35, 10))
    + count(5, usage(90, 20), usage(40, 2)))
  const { records } = await readCodex(home)
  assert.deepEqual(records.map(r => r.input), [15, 35, 40])
  assert.notEqual(records[0].session, records[1].session)
  assert.equal(records[1].session, records[2].session)
})

test('handles missing cumulative data, counters restarting and invalid subset values', async t => {
  const { home, path } = await fixture(t)
  await writeFile(path, count(1, usage(10, 10)) + count(2, undefined, usage(12, 8))
    + count(3, usage(30, 20)) + count(4, usage(4, 1, 10, 9)))
  const { records } = await readCodex(home)
  assert.deepEqual(records.map(r => [r.input, r.output, r.cached, r.reasoning]), [
    [10, 10, 0, 0], [12, 8, 0, 0], [8, 2, 0, 0], [4, 1, 4, 1],
  ])
})

test('cache writes use deltas and stay within non-read input', async t => {
  const { home, path } = await fixture(t)
  await writeFile(path,
    count(1, { ...usage(100, 6, 30), cache_write_input_tokens: 50 })
    + count(2, { ...usage(120, 9, 39), cache_write_input_tokens: 58 })
    + count(3, { ...usage(150, 15, 65), cache_write_input_tokens: 80 })
    + count(4, { ...usage(180, 18, 75), cache_write_input_tokens: 80 }))
  const { records } = await readCodex(home)
  assert.deepEqual(records.map(r => [r.input, r.cached, r.cacheWrite]), [
    [100, 30, 50], [20, 9, 8], [30, 26, 4], [30, 10, undefined],
  ])
})

test('handles large unrelated lines, live writes, refreshes and file removal', async t => {
  const { home, path } = await fixture(t)
  const partial = count(2, usage(3, 4)).trimEnd()
  await writeFile(path, line(0, 'response_item', { message: 'a'.repeat(2 ** 21) })
    + count(1, usage(2, 1)) + partial.slice(0, -2))
  const result = await readCodex(home)
  assert.equal(result.records.length, 1)
  assert.equal(result.warnings.length, 1)
  await appendFile(path, partial.slice(-2))
  const refreshed = await readCodex(home)
  assert.equal(refreshed.records.length, 2)
  assert.deepEqual(refreshed.warnings, [])
  assert.deepEqual(await readCodex(home), refreshed)
  await rm(path)
  assert.deepEqual(await readCodex(home), { files: 0, warnings: [], records: [] })
})

test('reads compressed rollouts alongside recent sessions and isolates corrupt files', async t => {
  const { home, path, archive } = await fixture(t)
  const older = meta('older') + context('model-a') + count(1, usage(30, 2))
  await writeFile(archive + '.zst', zstdCompressSync(older))
  await writeFile(path, meta('newer') + context('model-b') + count(2, usage(48, 6)))
  await writeFile(path + '.zst', 'invalid compressed data')
  const { records, files, warnings } = await readCodex(home)
  assert.equal(warnings.length, 1)
  assert.equal(files, 2)
  assert.deepEqual(records.map(r => [r.model, r.input]), [['model-a', 30], ['model-b', 48]])
})

test('merges resumed sessions without counting earlier totals again', async t => {
  const { home, path, archive } = await fixture(t)
  await writeFile(archive + '.zst', zstdCompressSync(meta('shared') + count(1, usage(100, 30))))
  await writeFile(path, line(5, 'session_meta', { id: 'shared' })
    + count(6, usage(120, 35), usage(20, 5)) + count(7, usage(150, 42)))
  const { records } = await readCodex(home)
  assert.equal(new Set(records.map(r => r.session)).size, 1)
  assert.deepEqual(records.map(r => [r.input, r.output]), [[100, 30], [20, 5], [30, 7]])
})

test('a fresh reader reuses only matching source files and prunes removed logs', async t => {
  const { home, path, archive } = await fixture(t)
  const directory = join(home, 'usage-cache')
  const indexPath = join(directory, 'codex-usage.zst')
  await writeFile(path, meta('secret-id', { cwd: 'secret-dir' }) + context('gpt-5.4')
    + line(2, 'response_item', { text: 'secret-text' })
    + count(3, { ...usage(50, 5, 40, 1), cache_write_input_tokens: 2 }))
  await writeFile(archive + '.zst', zstdCompressSync(meta('secret-archived') + count(4, usage(18, 4))))
  const first = await readCodex(home, directory)
  const raw = zstdDecompressSync(await readFile(indexPath)).toString()
  assert.doesNotMatch(raw, /secret|rollout|jsonl|\.codex/)

  // A separate module instance simulates restarting the desktop process.
  const { readCodex: restart } = await import('../server/codex.mjs?restart')
  const spy = t.mock.method(fs, 'createReadStream')
  syncBuiltinESMExports()
  t.after(() => { spy.mock.restore(); syncBuiltinESMExports() })
  assert.deepEqual(await restart(home, directory), first)
  assert.equal(spy.mock.callCount(), 0)
  await appendFile(path, count(5, usage(70, 15)))
  const { readCodex: changed } = await import('../server/codex.mjs?changed')
  const updated = await changed(home, directory)
  assert.deepEqual(updated.records.map(r => r.input), [50, 18, 20])
  assert.equal(spy.mock.callCount(), 1)
  await rm(archive + '.zst')
  assert.equal((await changed(home, directory)).records.length, 2)
  assert.equal(spy.mock.callCount(), 1)
  assert.equal(JSON.parse(zstdDecompressSync(await readFile(indexPath))).files.length, 1)
  assert.deepEqual(await readdir(directory), ['codex-usage.zst'])
})

test('corrupt and unavailable disk caches fall back to local logs', async t => {
  const { home, path } = await fixture(t)
  const directory = join(home, 'cache')
  await mkdir(directory)
  await writeFile(path, meta('a') + count(1, usage(10, 8)))
  const indexPath = join(directory, 'codex-usage.zst')
  await writeFile(indexPath, 'truncated')
  const result = await readCodex(home, directory)
  assert.deepEqual(result.warnings, [])
  assert.equal(result.records[0].input, 10)
  assert.equal(JSON.parse(zstdDecompressSync(await readFile(indexPath))).files.length, 1)
  // A regular file cannot be used as the cache directory.
  assert.deepEqual(await readCodex(home, indexPath), result)
})
