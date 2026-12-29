import assert from 'node:assert/strict'
import { mkdir, mkdtempDisposable, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRendererScan, UsageStore } from '../server/store.mjs'
import { readSnapshot } from '../src/usage.ts'

const a = { timestamp: '2026-12-20T14:30:00Z', tool: 'Codex', model: 'gpt-5.4', input: 10, output: 5, cached: 3, reasoning: 2 }
const b = { ...a, session: 'other-session' }
const c = { ...a, tool: 'Gemini CLI', model: 'gemini-2.5-flash', output: 10 }

async function fixture(t) {
  const temp = await mkdtempDisposable(join(tmpdir(), 'tokenflow-store-'))
  t.after(() => temp.remove())
  const home = temp.path
  const directory = join(home, 'imports')
  return { home, directory, store: new UsageStore(directory, home) }
}

test('a fresh home has empty usage, available source summaries and no read errors', async t => {
  const { store } = await fixture(t)
  const { sources, records, imports, warnings } = await store.scan()
  assert.deepEqual(records, [])
  assert.deepEqual(imports, [])
  assert.deepEqual(warnings, [])
  assert.deepEqual(sources.map(s => s.tool).sort(), ['Claude Code', 'Codex', 'Gemini CLI'])
  for (const source of sources) {
    assert.equal(source.files, 0)
    assert.equal(source.count, 0)
    assert.equal(source.tokens, 0)
    assert.equal(source.skipped, 0)
    assert.deepEqual(source.warnings, [])
  }
})

test('renderer reuses only its own unchanged records and always gets the latest metadata', async t => {
  const { store, home } = await fixture(t)
  const folder = join(home, '.claude', 'projects', 'one')
  await mkdir(folder, { recursive: true })
  const log = join(folder, 'session.jsonl')
  const entry = input => JSON.stringify({ type:'assistant', timestamp: a.timestamp,
    message: { id:'first', model:'claude-sonnet-4-5', usage: { input_tokens:input } } })
  await writeFile(log, entry(12))
  const scan = createRendererScan(store)
  const first = readSnapshot(await scan())
  assert.equal(first.records[0].input, 12)
  await writeFile(join(folder, 'partial.jsonl'), '{')
  const delta = await scan(first.revision)
  assert.equal('records' in JSON.parse(delta), false)
  const next = readSnapshot(delta, first)
  assert.equal(next.records, first.records)
  assert.equal(next.sources.find(s => s.tool === 'Claude Code').warnings.length, 1)
  assert.throws(() => readSnapshot(delta))
  assert.throws(() => readSnapshot(delta, { ...first, revision: -1 }))
  assert.deepEqual(readSnapshot(await scan()).records, first.records)

  await writeFile(log, entry(123))
  const changed = readSnapshot(await scan(first.revision), first)
  assert.notEqual(changed.revision, first.revision)
  assert.equal(changed.records[0].input, 123)
  assert.deepEqual(readSnapshot(await scan(first.revision)).records, changed.records)
  await writeFile(log, '')
  assert.deepEqual(readSnapshot(await scan(changed.revision), changed).records, [])
})

test('only the latest successful preview can commit once, and only normalized rows persist', async t => {
  const { store, directory, home } = await fixture(t)
  await store.scan()
  const stale = store.preview(JSON.stringify([c]), 'old.json')
  const { id, ...preview } = store.preview(JSON.stringify([{ ...a, prompt: 'private text' }, c]), 'new.json')
  assert.deepEqual(preview, {
    filename: 'new.json', count: 2, tokens: 35, tools: ['Codex', 'Gemini CLI'], duplicates: 0, skipped: 0, overlap: [],
  })
  await assert.rejects(store.commit(stale.id), /Select the file again/)
  assert.deepEqual(await readdir(directory), [])
  await store.commit(id)
  await assert.rejects(store.commit(id), /Select the file again/)
  assert.deepEqual(await readdir(directory), [id + '.json'])
  assert.doesNotMatch(await readFile(join(directory, id + '.json'), 'utf8'), /private text|prompt/)
  const restored = await new UsageStore(directory, home).scan()
  assert.equal(restored.records.length, 2)
  assert.equal(restored.imports[0].id, id)
  assert.equal(restored.imports[0].tokens, 35)
  assert.equal(restored.imports[0].skipped, 0)
  await store.scan()
  const pending = store.preview(JSON.stringify([b]), 'next.json')
  assert.equal(pending.count, 1)
  assert.throws(() => store.preview('invalid', 'bad.json'), /Invalid JSON/)
  await assert.rejects(store.commit(pending.id), /Select the file again/)
})

test('overlapping exports count the highest multiplicity per row and removal restores covered rows', async t => {
  const { store, directory } = await fixture(t)
  await store.scan()
  const first = store.preview(JSON.stringify([a, a, b]), 'first.json')
  assert.equal(first.count, 3)
  await store.commit(first.id)
  await store.scan()
  const second = store.preview(JSON.stringify([c, a, a, a]), 'second.json')
  assert.equal(second.duplicates, 2)
  assert.equal(second.count, 2)
  assert.equal(second.tokens, 35)
  assert.deepEqual(second.overlap, ['Codex'])
  await store.commit(second.id)
  const combined = await store.scan()
  assert.equal(combined.records.length, 5)
  assert.equal(combined.imports.reduce((sum, item) => sum + item.tokens, 0), 80)
  const repeat = store.preview(JSON.stringify([a, a, a, c]), 'renamed.json')
  assert.equal(repeat.count, 0)
  assert.equal(repeat.duplicates, 4)
  await assert.rejects(store.commit(repeat.id), /Select the file again/)
  assert.equal((await readdir(directory)).length, 2)

  await store.remove(first.id)
  const remaining = await store.scan()
  assert.deepEqual(remaining.imports.map(item => item.id), [second.id])
  assert.equal(remaining.records.length, 4)
  assert.equal(remaining.imports[0].duplicates, 0)
  assert.equal(remaining.imports[0].tokens, 65)
  assert.equal(remaining.records.filter(row => row.tool === 'Codex').length, 3)
  await assert.rejects(store.remove(first.id), /Import not found/)
})

test('removal accepts only scanned import IDs and leaves unrelated files untouched', async t => {
  const { store, home, directory } = await fixture(t)
  await store.scan()
  const outside = join(home, 'other.json')
  await writeFile(outside, 'untouched')
  await writeFile(join(directory, 'unrelated.json'), 'untouched')
  await writeFile(join(directory, '00000000-0000-0000-0000-000000000000.json'), 'broken')
  const { warnings, imports } = await store.scan()
  assert.equal(warnings.length, 1)
  assert.deepEqual(imports, [])
  for (const id of ['../other', 'unrelated', '00000000-0000-0000-0000-000000000000']) {
    await assert.rejects(store.remove(id), /Import not found/)
  }
  assert.equal(await readFile(outside, 'utf8'), 'untouched')
  assert.equal((await readdir(directory)).length, 2)
})

test('local records take precedence over matching imported usage, even after restarting', async t => {
  const { store, home, directory } = await fixture(t)
  const project = join(home, '.claude', 'projects', 'demo')
  await mkdir(project, { recursive: true })
  await writeFile(join(project, 'session.jsonl'), JSON.stringify({
    timestamp: a.timestamp, type: 'assistant', sessionId: 'one',
    message: { id: 'one', model: 'claude-sonnet-4-5', usage: { input_tokens: 5, output_tokens: 3 } },
  }))
  const local = await store.scan()
  assert.equal(local.records.length, 1)
  const preview = store.preview(JSON.stringify([...local.records, c]), 'activity.json')
  assert.equal(preview.duplicates, 1)
  assert.equal(preview.count, 1)
  await store.commit(preview.id)
  const restored = await new UsageStore(directory, home).scan()
  assert.equal(restored.records.length, 2)
  assert.equal(restored.imports[0].duplicates, 1)
  assert.equal(restored.imports[0].tokens, 20)
})

test('Claude Code summaries and deduplication use only native model records', async t => {
  const { store, home } = await fixture(t)
  const project = join(home, '.claude', 'projects', 'demo')
  await mkdir(project, { recursive: true })
  const log = join(project, 'session.jsonl')
  const text = ['claude-sonnet-4-5', 'external-model', undefined, 'gpt-5.4'].map((model, i) =>
    JSON.stringify({
      timestamp: a.timestamp, type: 'assistant', sessionId: 'one',
      message: { id: String(i), model, usage: { input_tokens: 5, output_tokens: 3 } },
    })
  ).join('\n')
  await writeFile(log, text)
  const { sources, records } = await store.scan()
  const source = sources.find(s => s.tool === 'Claude Code')
  assert.equal(source.count, 1)
  assert.equal(source.tokens, 8)
  assert.equal(source.skipped, 3)
  assert.deepEqual(records.map(row => row.model), ['claude-sonnet-4-5'])
  const preview = store.preview(JSON.stringify(records), 'activity.json')
  assert.equal(preview.duplicates, 1)
  assert.equal(preview.count, 0)
  assert.equal(await readFile(log, 'utf8'), text)
})

test('saved mixed imports keep their original files and exclude unsupported rows after restart', async t => {
  const { store, home, directory } = await fixture(t)
  await store.scan()
  const path = join(directory, '00000000-0000-0000-0000-000000000001.json')
  const text = JSON.stringify({
    filename: 'old.json', added: Date.now(),
    records: [a, { ...a, model: 'external-model' }, { ...a, model: 'Unknown' }, { ...c, tool: 'Other' }, c],
  })
  await writeFile(path, text)
  for (const reader of [store, new UsageStore(directory, home)]) {
    const { records, imports, warnings } = await reader.scan()
    assert.deepEqual(warnings, [])
    assert.deepEqual(records.map(row => row.model), [a.model, c.model])
    assert.deepEqual(imports[0].tools, [a.tool, c.tool])
    assert.equal(imports[0].tokens, 35)
    assert.equal(imports[0].skipped, 3)
    assert.equal(imports[0].duplicates, 0)
  }
  assert.equal(await readFile(path, 'utf8'), text)
})

test('mixed import previews separate skipped rows from matches and save only supported rows', async t => {
  const { store, home, directory } = await fixture(t)
  await store.scan()
  await store.commit(store.preview(JSON.stringify([a]), 'first.json').id)
  await store.scan()
  const rows = [a, { ...b, model: 'external-model' }, { ...c, model: undefined }, c]
  const preview = store.preview(JSON.stringify(rows), 'second.json')
  assert.equal(preview.count, 1)
  assert.equal(preview.tokens, 20)
  assert.deepEqual(preview.tools, [c.tool])
  assert.equal(preview.skipped, 2)
  assert.equal(preview.duplicates, 1)
  await store.commit(preview.id)
  const saved = JSON.parse(await readFile(join(directory, preview.id + '.json'), 'utf8'))
  assert.deepEqual(saved.records.map(row => row.model), [a.model, c.model])
  const restored = await new UsageStore(directory, home).scan()
  assert.equal(restored.records.length, 2)
  assert.equal(restored.imports.reduce((sum, item) => sum + item.tokens, 0), 35)
})

test('a preview with no supported records cannot save an empty import or an earlier preview', async t => {
  const { store, directory } = await fixture(t)
  await store.scan()
  const previous = store.preview(JSON.stringify([a]), 'first.json')
  const empty = store.preview(JSON.stringify([{ ...a, model: 'external-model' }]), 'second.json')
  assert.equal(empty.skipped, 1)
  assert.equal(empty.count, 0)
  assert.equal(empty.duplicates, 0)
  assert.deepEqual(empty.tools, [])
  for (const { id } of [previous, empty]) await assert.rejects(store.commit(id), /Select the file again/)
  assert.deepEqual(await readdir(directory), [])
})
