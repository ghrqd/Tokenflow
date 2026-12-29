import test from 'node:test'
import assert from 'node:assert/strict'
import Papa from 'papaparse'
import { csv, exportActivity, template } from '../src/usage.ts'

test('CSV protects formula prefixes after formatting characters and whitespace', () => {
  const labels = ['=1', ' +1', '\u200B-1', '\uFEFF@label', '\tlabel', '\rlabel', '\nlabel',
    '＝1', '＋1', '－1', '＠label']
  const parsed = Papa.parse(csv([labels]), { delimiter: ',' })
  assert.deepEqual(parsed.errors, [])
  assert.deepEqual(parsed.data, [labels.map(label => "'" + label)])
})

test('CSV quotes delimiters and preserves ordinary model names and numbers', () => {
  assert.equal(csv([['gpt-5.4', 12, 'a;b', 'a\tb', 'a,b', 'a"b']]), 'gpt-5.4,12,"a;b","a\tb","a,b","a""b"')
})

test('Activity exports include only usage columns, even when a row has extra metadata', () => {
  const row = {
    timestamp: '2026-01-01T00:00:00.000Z', tool: 'Codex', model: 'gpt-5.4',
    input: 10, output: 5, cached: 3, reasoning: 2, session: 'session1',
    filename: 'private.json', prompt: 'private text', project: 'private folder',
  }
  assert.equal(exportActivity([row]), template + '\r\n2026-01-01T00:00:00.000Z,Codex,gpt-5.4,10,5,3,2,session1,0,0')
})
