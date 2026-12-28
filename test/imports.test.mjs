import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseImport } from '../server/imports.mjs'

const base = { date: '2026-12-25', tool: 'A', input: 10, output: 3 }
const parseRow = changes => parseImport(JSON.stringify([{ ...base, ...changes }]), 'usage.json')[0]

test('CSV template supports BOM, quoted values, commas and explicit zones', () => {
  const csv = '\uFEFFtimestamp,tool,model,input,output,cached,reasoning,session\r\n' +
    '2026-01-01T01:02:03+02:00,"A, ""test""",M,"1,200",40,1000,7,s1\r\n'
  assert.deepEqual(parseImport(csv, 'USAGE.CSV'), [{
    timestamp: '2025-12-31T23:02:03.000Z', tool: 'A, "test"', model: 'M', input: 1200,
    output: 40, cached: 1000, reasoning: 7, session: 's1',
  }])
})

test('date-only data stays on the local day and missing optional values get defaults', () => {
  const localTime = new Date(2026, 11, 25).toISOString()
  const [csv] = parseImport('date,tool,input,output\n2026-12-25,A,10,3', 'test.csv')
  assert.deepEqual(csv, {
    timestamp: localTime, tool: 'A', model: 'Unknown', input: 10, output: 3,
    cached: 0, reasoning: 0, session: '',
  })
  assert.deepEqual(csv, parseRow({}))
  assert.deepEqual(csv, parseRow({ date: '2026-12-25 00:00:00' }))
})

test('JSON accepts records wrapper and common aliases, dropping unneeded fields', () => {
  const data = { records: [{
    timestamp: '2024-02-29T23:30:12.123Z', toolName: ' B ', model_id: 'V',
    prompt_tokens: 200, completion_tokens: 80, cachedInputTokens: 50,
    'Reasoning Tokens': 70, total_tokens: 280, session_id: 'abc', prompt: 'irrelevant',
  }] }
  assert.deepEqual(parseImport(JSON.stringify(data), 'records.json'), [{
    timestamp: '2024-02-29T23:30:12.123Z', tool: 'B', model: 'V',
    input: 200, output: 80, cached: 50, reasoning: 70, session: 'abc',
  }])
})

test('Cursor CSV counts regular, written and cached input exactly once', () => {
  const csv = 'Date,User,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost\n' +
    '2026-09-05T09:05:07.000Z,user@example.com,Included,model-x,No,120,40,2000,200,2360,-'
  assert.deepEqual(parseImport(csv, 'usage-events.csv'), [{
    timestamp: '2026-09-05T09:05:07.000Z', tool: 'Cursor', model: 'model-x',
    input: 2160, output: 200, cached: 2000, cacheWrite: 120, reasoning: 0, session: '',
  }])
  assert.throws(() => parseImport(csv.replace('Cache Read', 'Missing'), 'u.csv'), /Row 2: For Cursor/)
})

test('rejects ambiguous or invalid records without returning partial data', () => {
  const invalid = [
    { date: '2026-02-29' }, { date: '2026-13-32' }, { date: '2026-11-01T24:00Z' },
    { date: '12/25/2026' }, { date: null }, { tool: ' ' }, { tool: ['x'] },
    { input: -1 }, { output: 1.5 }, { input: null }, { input: '' }, { output: true },
    { cached: 11 }, { cached: 9, cacheWrite: 3 }, { cacheWrite1h: 1 }, { reasoning: 4 }, { total_tokens: 30 }, { input: '1,50' },
    { input: Number.MAX_SAFE_INTEGER }, { output: 1e21 }, { input_tokens: 10 },
  ]
  for (const item of invalid) {
    const bytes = JSON.stringify([base, { ...base, ...item }])
    assert.throws(() => parseImport(bytes, 'file.json'), /^Error: Row 2:/)
  }
})

test('file and row errors describe malformed data without reproducing it', () => {
  for (const [text, name, expected] of [
    ['', 'empty.csv', /empty/], ['date,tool,input,output', 'empty.csv', /at least one/],
    ['[]', 'empty.json', /at least one/], ['{}', 'empty.json', /array/],
    ['[null]', 'file.json', /Row 1/], ['private', 'file.json', /Invalid JSON/],
    ['private', 'file.exe', /CSV or JSON/],
    ['date,tool,input,output\nprivate,2', 'file.csv', /Row 2/],
    ['date,tool,input,output\n"private', 'file.csv', /Row 2/],
    ['date,tool,input,input\n2026-12-12,private,1,2', 'file.csv', /Row 1/],
  ]) {
    assert.throws(() => parseImport(text, name), error =>
      expected.test(error.message) && !error.message.includes('private'))
  }
})
