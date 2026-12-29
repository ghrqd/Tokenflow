import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseImport } from '../server/imports.mjs'

const base = { date: '2026-12-25', tool: 'Codex', model: 'gpt-5.4', input: 10, output: 3 }
const parseRow = changes => parseImport(JSON.stringify([{ ...base, ...changes }]), 'usage.json').records[0]

test('CSV template supports BOM, quoted values, commas and explicit zones', () => {
  const csv = '\uFEFFtimestamp,tool,model,input,output,cached,reasoning,session\r\n' +
    '2026-01-01T01:02:03+02:00,"codex",gpt-5.4,"1,200",40,1000,7,"s1, ""test"""\r\n'
  assert.deepEqual(parseImport(csv, 'USAGE.CSV').records, [{
    timestamp: '2025-12-31T23:02:03.000Z', tool: 'Codex', model: 'gpt-5.4', input: 1200,
    output: 40, cached: 1000, reasoning: 7, session: 'd95574d4fbc7052d4d5b',
  }])
})

test('date-only data stays on the local day and missing optional values get defaults', () => {
  const localTime = new Date(2026, 11, 25).toISOString()
  const [csv] = parseImport('date,tool,model,input,output\n2026-12-25,Codex,gpt-5.4,10,3', 'test.csv').records
  assert.deepEqual(csv, {
    timestamp: localTime, tool: 'Codex', model: 'gpt-5.4', input: 10, output: 3,
    cached: 0, reasoning: 0, session: '',
  })
  assert.deepEqual(csv, parseRow({}))
  assert.deepEqual(csv, parseRow({ date: '2026-12-25 00:00:00' }))
})

test('JSON accepts records wrapper and common aliases, dropping unneeded fields', () => {
  const data = { records: [{
    timestamp: '2024-02-29T23:30:12.123Z', toolName: ' Gemini ', model_id: 'gemini-2.5-flash',
    prompt_tokens: 200, completion_tokens: 80, cachedInputTokens: 50,
    'Reasoning Tokens': 70, total_tokens: 280, session_id: 'abc', prompt: 'irrelevant',
  }] }
  assert.deepEqual(parseImport(JSON.stringify(data), 'records.json').records, [{
    timestamp: '2024-02-29T23:30:12.123Z', tool: 'Gemini CLI', model: 'gemini-2.5-flash',
    input: 200, output: 80, cached: 50, reasoning: 70, session: '5cc6f266fd8cf6d183f8',
  }])
})

test('mixed CSV keeps only native tool and model pairs, regardless of pricing coverage', () => {
  const csv = ['date,tool,model,input,output',
    '2026-12-25,Codex,openai/gpt-5.4,10,1',
    '2026-12-25,Claude,anthropic/claude-sonnet-4-5,10,1',
    '2026-12-25,Gemini CLI,models/gemini-2.5-flash,10,1',
    '2026-12-25,Codex,o3-mini,10,1',
    '2026-12-25,Codex,codex-mini-latest,10,1',
    '2026-12-25,Claude Code,external-model,10,1',
    '2026-12-25,Claude Code,gpt-5.4,10,1',
    '2026-12-25,Other,gemini-2.5-flash,10,1',
    '2026-12-25,Codex,other/gpt-5.4,10,1',
    '2026-12-25,Codex,Unknown,10,1',
    '2026-12-25,Gemini CLI,,10,1',
    '2026-12-25,,claude-opus-4-5,10,1',
  ].join('\n')
  const { records, skipped } = parseImport(csv, 'usage.csv')
  assert.deepEqual(records.map(r => r.tool), ['Codex', 'Claude Code', 'Gemini CLI', 'Codex', 'Codex'])
  assert.equal(skipped, 7)
})

test('missing models and mismatched provider prefixes never create usage', () => {
  const rows = [undefined, '', 'google/gpt-5.4', 'tool-gpt-5.4', 'gemini-2.5-pro', 'external-model']
    .map(model => ({ ...base, model }))
  assert.deepEqual(parseImport(JSON.stringify(rows), 'data.json'), { records: [], skipped: rows.length })
})

test('rejects ambiguous or invalid records without returning partial data', () => {
  const invalid = [
    { date: '2026-02-29' }, { date: '2026-13-32' }, { date: '2026-11-01T24:00Z' },
    { date: '12/25/2026' }, { date: null }, { model: ['x'] }, { tool: ['x'] },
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
