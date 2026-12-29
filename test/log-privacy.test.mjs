import assert from 'node:assert/strict'
import { mkdir, mkdtempDisposable, readFile, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { loadIndex } from '../server/codex-cache.mjs'
import { readCodex } from '../server/codex.mjs'
import { logLines } from '../server/logs.mjs'
import { isNativeModel, logModel } from '../server/models.mjs'
import { readClaude, readGemini } from '../server/tools.mjs'

async function fixture(t) {
  const temp = await mkdtempDisposable(join(tmpdir(), 'tokenflow-log-privacy-'))
  t.after(() => temp.remove())
  return temp.path
}

test('CLI discovery skips junctions in root, project, chats and nested log folders', async t => {
  const base = await fixture(t)
  const outside = join(base, 'private')
  for (const folder of ['', 'sessions', 'projects', 'tmp/project/chats', 'chats']) {
    const dir = join(outside, folder)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'log.jsonl'), '{}')
  }
  for (const [read, paths] of [
    [readCodex, ['.codex', '.codex/sessions', '.codex/archived_sessions/copy']],
    [readClaude, ['.claude', '.claude/projects', '.claude/projects/copy']],
    [readGemini, ['.gemini', '.gemini/tmp/project', '.gemini/tmp/project/chats', '.gemini/tmp/project/chats/copy']],
  ]) {
    for (const [i, path] of paths.entries()) {
      const home = join(base, read.name + i)
      const link = join(home, path)
      await mkdir(dirname(link), { recursive: true })
      await symlink(outside, link, 'junction')
      const result = await read(home)
      assert.equal(result.files, 0, path)
      assert.doesNotMatch(JSON.stringify(result), /private/)
    }
  }
})

test('unsupported model text stays out of the Codex index and invalid cached values force a rescan', async t => {
  const home = await fixture(t)
  const dir = join(home, '.codex', 'sessions')
  const cache = join(home, 'cache')
  const file = join(cache, 'codex-usage.zst')
  await mkdir(dir, { recursive: true })
  const timestamp = '2026-01-02T03:04:05.000Z'
  await writeFile(join(dir, 'test.jsonl'), [
    { type: 'turn_context', payload: { model: 'private-project' } },
    { type: 'event_msg', timestamp, payload: { type: 'token_count', info: {
      total_token_usage: { input_tokens: 42, output_tokens: 2 },
    } } },
  ].map(value => JSON.stringify(value)).join('\n'))
  await readCodex(home, cache)
  const raw = zstdDecompressSync(await readFile(file)).toString()
  assert.doesNotMatch(raw, /private-project/)
  const index = await loadIndex(cache)
  const [entry] = index.values()
  assert.equal(entry.records[0].model, 'Unknown')
  assert.equal(entry.records[0].input, 42)
  for (const [field, value] of [[0, '2026-01-02'], [1, 'private-project']]) {
    const data = JSON.parse(raw)
    data.files[0][3][0][field] = value
    await writeFile(file, zstdCompressSync(JSON.stringify(data)))
    assert.equal(await loadIndex(cache), null)
  }
})

test('an obsolete cache is replaced even after all source logs are removed', async t => {
  const home = await fixture(t)
  const file = join(home, 'codex-usage.zst')
  await writeFile(file, zstdCompressSync('{"version":1,"files":["private"]}'))
  await readCodex(home, home)
  assert.deepEqual(await loadIndex(home), new Map())
  assert.doesNotMatch(zstdDecompressSync(await readFile(file)).toString(), /private/)
})

test('model validation rejects control characters and clipped model names', () => {
  for (const model of ['gpt-5.4\nprivate', 'gpt-5.4\tmini', 'gpt-5.4\u2028mini', 'gpt-5.4\u202Emini']) {
    assert.equal(logModel(model), 'Unknown')
    assert.equal(isNativeModel({ tool: 'Codex', model }), false)
  }
  assert.equal(logModel('gpt-5.4-' + 'a'.repeat(160)), 'Unknown')
  assert.equal(isNativeModel({ tool: 'Claude Code', model: 'claude-opus-4-5-user@example.com' }), false)
  assert.equal(isNativeModel({ tool: 'Claude Code', model: 'claude-opus-4-5@20251101' }), true)
})

test('line reader bounds oversized entries and resumes with complete UTF-8 lines', async () => {
  const chunk = Buffer.alloc(1024 * 1024, 65)
  const unicode = Buffer.from('héllo\n')
  const source = [...Array(17).fill(chunk), Buffer.from('suffix\n'), unicode.subarray(0, 2),
    unicode.subarray(2), Buffer.from('last')]
  const lines = []
  let skipped = 0
  for await (const line of logLines(source, () => { skipped++ })) lines.push(line.toString())
  assert.deepEqual(lines, ['héllo', 'last'])
  assert.equal(skipped, 1)
})
