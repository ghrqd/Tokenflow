import assert from 'node:assert/strict'
import { mkdir, mkdtempDisposable, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { UsageStore } from '../server/store.mjs'

const a = { timestamp: '2026-12-20T14:30:00Z', tool: 'Chat', input: 10, output: 5, cached: 3, reasoning: 2 }
const b = { ...a, session: 'other-session' }
const c = { ...a, tool: 'Editor', output: 10 }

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
    assert.deepEqual(source.warnings, [])
  }
})

test('only the latest successful preview can commit once, and only normalized rows persist', async t => {
  const { store, directory, home } = await fixture(t)
  await store.scan()
  const stale = store.preview(JSON.stringify([c]), 'old.json')
  const { id, ...preview } = store.preview(JSON.stringify([{ ...a, prompt: 'private text' }, c]), 'new.json')
  assert.deepEqual(preview, {
    filename: 'new.json', count: 2, tokens: 35, tools: ['Chat', 'Editor'], duplicates: 0, overlap: [],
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
  assert.deepEqual(second.overlap, ['Chat'])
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
  assert.equal(remaining.records.filter(row => row.tool === 'Chat').length, 3)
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
    message: { id: 'one', model: 'demo', usage: { input_tokens: 5, output_tokens: 3 } },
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
