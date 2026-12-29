// Run with Electron after building. Exercise the real preload and renderer
// against a temporary home without opening dialogs or reading personal logs.
const electron = require('electron')
const assert = require('node:assert/strict')
const { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } = require('node:fs')
const { homedir, tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { isDeepStrictEqual } = require('node:util')

// Let Node own the profile so cleanup runs after Electron releases its files.
if (!process.versions.electron) {
  const { execFileSync } = require('node:child_process')
  const temp = mkdtempDisposableSync(join(tmpdir(), 'tokenflow-smoke-'))
  try {
    execFileSync(electron, [__filename], {
      stdio: 'inherit', windowsHide: true,
      env: { ...process.env, TOKENFLOW_SMOKE: temp.path, HOME: temp.path, USERPROFILE: temp.path },
    })
  } finally {
    temp.remove()
  }
  return
}

const { app, dialog } = electron
const home = process.env.TOKENFLOW_SMOKE
assert.ok(home && home.startsWith(join(tmpdir(), 'tokenflow-smoke-')))
assert.equal(homedir(), home)
app.setPath('userData', home)
app.setPath('sessionData', home)
app.getAppPath = () => resolve(__dirname, '..')
const folder = join(home, '.claude', 'projects', 'example')
mkdirSync(folder, { recursive: true })
const timestamp = new Date().toISOString()
function writeClaudeLog(model) {
  writeFileSync(join(folder, 'example.jsonl'), JSON.stringify({
    timestamp, type: 'assistant', sessionId: 'private-session',
    message: { id: 'example', model, usage: { input_tokens: 37, output_tokens: 4 } },
  }))
}
writeClaudeLog('claude-sonnet-4-5')
const input = join(home, 'test.csv')
const output = join(home, 'out.csv')
writeFileSync(input, [
  'timestamp,tool,model,input,output,session',
  timestamp + ',Codex,gpt-5.4,18,6,private-label',
  timestamp + ',Claude Code,claude-sonnet-4-5,11,2,private-label',
].join('\n'))
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] })
dialog.showSaveDialog = async () => ({ canceled: false, filePath: output })
dialog.showErrorBox = () => fail('window creation')
const timer = setTimeout(() => fail('startup timeout'), 20000)
function fail(step) {
  console.error('Desktop check failed during ' + step)
  app.exit(1)
}

app.once('browser-window-created', (_event, win) => {
  win.show = () => {}
  const page = win.webContents
  const run = source => page.executeJavaScript(source)
  const refresh = () => run(`document.querySelector('[aria-label="Refresh local usage"]').click()`)
  async function expectBreakdown(expected) {
    // Read every Overview row, including non-interactive placeholders.
    for (let i = 0; i < 100; i++) {
      const actual = await run(`(() => {
        const body = document.querySelector('.usage-table tbody')
        return body && Array.from(body.rows, row => [
          row.cells[0].textContent.trim(), row.querySelector('td.strong')?.textContent ?? null,
        ])
      })()`)
      if (isDeepStrictEqual(actual, expected)) return
      await delay(50)
    }
    assert.fail('Usage breakdown did not update.')
  }
  page.once('did-finish-load', async () => {
    let step = 'local rendering'
    try {
      assert.equal(page.getURL(), 'tokenflow://app/index.html')
      assert.equal(page.session.isPersistent(), false)
      for (let i = 0; i < 100 && !await run("document.body.innerText.includes('Updated at')"); i++) await delay(50)
      assert.ok(await run("document.body.innerText.includes('Updated at') && document.styleSheets.length > 0"))
      await run('document.fonts.ready.then(() => true)')
      assert.ok(await run("Array.from(document.fonts).some(font => font.status === 'loaded')"))
      assert.ok(await run('Array.from(document.images).every(image => image.naturalWidth > 0)'))
      step = 'renderer isolation'
      assert.ok(await run("typeof window.require === 'undefined' && typeof window.process === 'undefined'"))
      assert.ok(await run("fetch(location.href).then(() => false, () => true)"))
      step = 'reading logs'
      const scan = async () => JSON.parse(await run('window.tokenflow.scan()'))
      const initial = await scan()
      assert.deepEqual(initial.records.map(row => row.input), [37])
      assert.doesNotMatch(JSON.stringify(initial), /private-session/)
      step = 'supported Claude usage in Overview'
      await expectBreakdown([['Claude Code', '41']])
      step = 'unsupported Claude usage hidden in Overview'
      writeClaudeLog('unsupported-model')
      await refresh()
      await expectBreakdown([])
      const unsupported = await scan()
      assert.deepEqual(unsupported.records, [])
      assert.equal(unsupported.sources.find(source => source.tool === 'Claude Code').skipped, 1)
      step = 'settings'
      assert.ok(await run("window.tokenflow.setTheme('light')"))
      assert.equal(readFileSync(join(home, 'theme.txt'), 'utf8'), 'light')
      assert.deepEqual(await run('window.tokenflow.getRates()'), [])
      step = 'import and export'
      const { id } = await run('window.tokenflow.preview()')
      assert.match(id, /^[a-f0-9-]{36}$/)
      await run('window.tokenflow.commit(' + JSON.stringify(id) + ')')
      const data = await scan()
      assert.deepEqual(data.records.map(row => row.input), [18, 11])
      assert.doesNotMatch(JSON.stringify(data), /private-label/)
      step = 'supported imported usage in Overview'
      await refresh()
      await expectBreakdown([['Codex', '24'], ['Claude Code', '13']])
      step = 'export and import removal'
      assert.ok(await run("window.tokenflow.save('template', 'example')"))
      assert.equal(readFileSync(output, 'utf8'), '\uFEFFexample')
      await run('window.tokenflow.remove(' + JSON.stringify(id) + ')')
      assert.deepEqual((await scan()).records, [])
      await refresh()
      await expectBreakdown([])
      clearTimeout(timer)
      console.log('Desktop checks passed for rendering, isolation, Overview tool filtering, settings, imports and CSV saves.')
      app.exit(0)
    } catch {
      fail(step)
    }
  })
})
import('../desktop/main.mjs').catch(() => fail('loading application'))
