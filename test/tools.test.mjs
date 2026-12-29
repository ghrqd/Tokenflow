import assert from 'node:assert/strict'
import fs, { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { readClaude, readGemini } from '../server/tools.mjs'

const claudeModel = 'claude-sonnet-4-5'
const timestamp = '2026-03-11T05:00:00.000Z'
const later = '2026-03-11T05:01:00.000Z'

async function fixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'usage-readers-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  async function put(name, data) {
    const path = join(home, name)
    await mkdir(dirname(path), { recursive: true })
    const text = Array.isArray(data)
      ? data.map(item => typeof item === 'string' ? item : JSON.stringify(item)).join('\n')
      : JSON.stringify(data, null, 2)
    await writeFile(path, text)
  }
  return { home, put }
}

function spyReads(t, method) {
  const spy = t.mock.method(fs, method)
  syncBuiltinESMExports()
  t.after(() => { spy.mock.restore(); syncBuiltinESMExports() })
  return spy.mock
}

test('missing CLI folders do not affect the other sources', async t => {
  const { home } = await fixture(t)
  for (const read of [readClaude, readGemini]) {
    assert.deepEqual(await read(home), { records: [], files: 0, warnings: [] })
  }
})

test('Claude uses the final snapshot per message and includes both cache counters once', async t => {
  const { home, put } = await fixture(t)
  const initial = {
    type: 'assistant', sessionId: 'private-session', timestamp,
    message: { id: 'a', model: claudeModel, content: 'private-text', usage: { input_tokens: 500, output_tokens: 0 } },
  }
  const usage = { input_tokens: 100, cache_read_input_tokens: 30, cache_creation_input_tokens: 5, output_tokens: 40 }
  const final = { ...initial, timestamp: later, message: { ...initial.message, usage } }
  await put('.claude/projects/private-root/session.jsonl', [
    initial, final, final, { ...initial, type: 'user' },
    { ...initial, message: { ...initial.message, id: 'b', model: '<synthetic>' } },
  ])
  await put('.claude/projects/project/fork/subagents/agent.jsonl', [initial])
  const result = await readClaude(home)
  assert.equal(result.files, 2)
  assert.deepEqual(result.warnings, [])
  assert.equal(result.records.length, 1)
  const [{ session, ...row }] = result.records
  assert.ok(session)
  assert.deepEqual(row, {
    tool: 'Claude Code', model: claudeModel, timestamp: later,
    input: 135, output: 40, cached: 30, cacheWrite: 5, reasoning: 0,
  })
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test('Claude distinguishes write lifetimes without adding the aggregate twice', async t => {
  const { home, put } = await fixture(t)
  const usage = {
    input_tokens: 12, output_tokens: 20, cache_read_input_tokens: 50,
    cache_creation: { ephemeral_5m_input_tokens: 18, ephemeral_1h_input_tokens: 9 },
  }
  await put('.claude/projects/test/log.jsonl', [
    { type: 'assistant', timestamp, message: { id: 'a', model: claudeModel, usage: { ...usage, cache_creation_input_tokens: 27 } } },
    { type: 'assistant', timestamp: later, message: { id: 'b', model: claudeModel, usage } },
  ])
  const { records, warnings } = await readClaude(home)
  assert.deepEqual(warnings, [])
  assert.equal(records.length, 2)
  for (const row of records) {
    assert.equal(row.input, 89)
    assert.equal(row.cached, 50)
    assert.equal(row.cacheWrite, 27)
    assert.equal(row.cacheWrite1h, 9)
  }
})

test('unreadable lines and bad counters are skipped without leaking contents or losing valid rows', async t => {
  const { home, put } = await fixture(t)
  const event = { type: 'assistant', timestamp, message: { model: claudeModel, usage: { input_tokens: 2, output_tokens: 3 } } }
  await put('.claude/projects/test/log.jsonl', [
    '{"content": "secret"', null, { ...event, timestamp: 'invalid' },
    { ...event, message: { ...event.message, usage: { input_tokens: -2, output_tokens: 3 } } },
    { ...event, message: { ...event.message, usage: { input_tokens: '4', output_tokens: 3 } } }, event,
  ])
  const result = await readClaude(home)
  assert.equal(result.records.length, 1)
  assert.equal(result.records[0].input, 2)
  assert.ok(result.warnings.length > 0)
  assert.doesNotMatch(JSON.stringify(result), /secret/)
})

test('Gemini handles migrated JSON, JSONL revisions, checkpoints and nested subagents', async t => {
  const { home, put } = await fixture(t)
  const folder = '.gemini/tmp/project/chats/'
  const event = {
    type: 'gemini', model: 'gemini-2.5-flash', id: 'm1', timestamp, content: 'private-text',
    tokens: { input: 58, output: 5, cached: 10, thoughts: 7, tool: 20, total: 90 },
  }
  await put(folder + 'session-1.json', { sessionId: 'session', messages: [event] })
  await put(folder + 'session-1.jsonl', [
    { sessionId: 'session' }, { ...event, tokens: null }, event, { $set: { messages: [event] } },
    { ...event, type: 'user', id: 'm2' },
  ])
  await put(folder + 'session/subagent.jsonl', [{ sessionId: 'subagent' }, { ...event, id: 'm3' }])
  await put('.gemini/tmp/project/unrelated.json', { messages: [{ ...event, id: 'm4' }] })
  const result = await readGemini(home)
  assert.equal(result.files, 3)
  assert.deepEqual(result.warnings, [])
  assert.equal(result.records.length, 2)
  assert.notEqual(result.records[0].session, result.records[1].session)
  for (const { session, ...row } of result.records) {
    assert.ok(session)
    assert.deepEqual(row, {
      tool: 'Gemini CLI', model: 'gemini-2.5-flash', timestamp,
      input: 78, output: 12, cached: 10, reasoning: 7,
    })
  }
})

test('Claude reuses unchanged files, detects same-size edits and restores covered revisions after removal', async t => {
  const { home, put } = await fixture(t)
  const original = '.claude/projects/test/log.jsonl'
  const revision = '.claude/projects/test/fork/log.jsonl'
  const entry = (id, timestamp, input) => ({
    type: 'assistant', timestamp, message: { id, model: claudeModel, usage: { input_tokens: input } },
  })
  const anonymous = entry(undefined, timestamp, 7)
  await put(original, [entry('shared', timestamp, 10), anonymous, anonymous])
  await put(revision, [entry('shared', later, 20)])
  const reads = spyReads(t, 'open')
  const inputs = result => result.records.map(r => r.input).sort((a,b) => a-b)
  const first = await readClaude(home)
  assert.deepEqual(inputs(first), [7, 7, 20])
  assert.deepEqual(await readClaude(home), first)
  assert.equal(reads.callCount(), 2)

  await put(revision, [entry('shared', later, 30)])
  await utimes(join(home, revision), 100, 100)
  assert.deepEqual(inputs(await readClaude(home)), [7, 7, 30])
  assert.equal(reads.callCount(), 3)
  await rm(join(home, revision))
  assert.deepEqual(inputs(await readClaude(home)), [7, 7, 10])
  assert.equal(reads.callCount(), 3)
  await rm(join(home, original))
  assert.deepEqual(await readClaude(home), { records: [], warnings: [], files: 0 })
})

test('Gemini caches JSON and JSONL independently, preserving warnings until a partial write finishes', async t => {
  const { home, put } = await fixture(t)
  const folder = '.gemini/tmp/test/chats/'
  const original = { type: 'gemini', timestamp, id: 'm1', model: 'gemini-2.5-flash', tokens: { input: 9 } }
  const revision = JSON.stringify({ ...original, timestamp: later, tokens: { input: 18 } })
  await put(folder + 'a.json', { messages: [original] })
  await put(folder + 'b.jsonl', [revision.slice(0, -2)])
  const reads = spyReads(t, 'open')
  const callsFor = suffix => reads.calls.filter(call => call.arguments[0].endsWith(suffix)).length
  const first = await readGemini(home)
  assert.equal(first.records[0].input, 9)
  assert.equal(first.warnings.length, 1)
  assert.deepEqual(await readGemini(home), first)
  assert.equal(callsFor('.json'), 1)
  assert.equal(callsFor('.jsonl'), 1)

  await appendFile(join(home, folder, 'b.jsonl'), revision.slice(-2))
  const next = await readGemini(home)
  assert.deepEqual(next.records.map(row => row.input), [18])
  assert.deepEqual(next.warnings, [])
  assert.equal(callsFor('.json'), 1)
  assert.equal(callsFor('.jsonl'), 2)
})

test('a failed read retries even with unchanged metadata and different homes stay separate', async t => {
  const a = await fixture(t), b = await fixture(t)
  const file = '.gemini/tmp/test/chats/log.json'
  for (const [fixture, input] of [[a, 1], [b, 2]]) {
    await fixture.put(file, { messages: [{ type: 'gemini', timestamp, id: 'same', tokens: { input } }] })
  }
  const reads = spyReads(t, 'open')
  reads.mockImplementationOnce(async () => { throw Error('Transient failure') })
  const failed = await readGemini(a.home)
  assert.deepEqual(failed.records, [])
  assert.equal(failed.warnings.length, 1)
  const recovered = await readGemini(a.home)
  assert.deepEqual(recovered.warnings, [])
  assert.equal(recovered.records[0].input, 1)
  assert.equal((await readGemini(b.home)).records[0].input, 2)
  assert.deepEqual(await readGemini(a.home), recovered)
  assert.equal(reads.callCount(), 3)
})
