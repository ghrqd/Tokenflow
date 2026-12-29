import assert from 'node:assert/strict'
import { link, mkdir, mkdtempDisposable, readFile, rename, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { allowedRequest, cleanRates, dashboard, secureSession, trustedSender } from '../desktop/security.mjs'
import { checkLocalPath, readLimited, writeLocal } from '../server/files.mjs'
import { createRendererScan, UsageStore } from '../server/store.mjs'
import { exportActivity } from '../src/usage.ts'

async function fixture(t) {
  const temp = await mkdtempDisposable(join(tmpdir(), 'tokenflow-security-'))
  t.after(() => temp.remove())
  return temp.path
}

test('offline dashboard accepts only its own static resources', async () => {
  const request = (url, method = 'GET') => ({ url, method })
  const allowed = ['index.html', 'mark.svg', 'icon.png', 'assets/index-0a_bc123.js',
    'assets/index-abcdefgh.css', 'assets/inter-latin-wght-normal-DJf-PKTH.woff2']
  for (const name of allowed) assert.ok(allowedRequest(request('tokenflow://app/' + name)))
  assert.equal(allowedRequest(request(dashboard, 'POST')), false)
  for (const url of ['http://localhost/', 'https://example.invalid/', 'ws://localhost/',
    'file:///private.json', 'tokenflow://other/index.html', 'tokenflow://app/../package.json',
    'tokenflow://app/assets/other.js', 'tokenflow://app/assets/%2E%2E/index.html',
    'tokenflow://app/desktop/main.mjs', dashboard + '?query', dashboard + '#fragment']) {
    assert.equal(allowedRequest(request(url)), false)
  }
  const handlers = {}
  secureSession({
    setPermissionCheckHandler(fn) { handlers.check = fn },
    setPermissionRequestHandler(fn) { handlers.request = fn },
    setDevicePermissionHandler(fn) { handlers.device = fn },
    setDisplayMediaRequestHandler(fn) { handlers.media = fn },
    on(name, fn) { handlers[name] = fn },
    webRequest: { onBeforeRequest(fn) { handlers.before = fn } },
    protocol: { handle(name, fn) { handlers[name] = fn } },
  }, process.cwd())
  assert.equal(handlers.check(), false)
  assert.equal(handlers.device(), false)
  handlers.media({}, value => assert.equal(value, null))
  handlers.request({}, 'geolocation', value => assert.equal(value, false))
  handlers.before(request('https://example.invalid/'), value => assert.ok(value.cancel))
  let blocked = false
  handlers['will-download']({ preventDefault() { blocked = true } })
  assert.ok(blocked)
  assert.equal((await handlers.tokenflow(request('tokenflow://app/package.json'))).status, 403)
  const page = await handlers.tokenflow(request(dashboard))
  assert.equal(page.status, 200)
  assert.equal(page.headers.get('Content-Security-Policy'), "frame-ancestors 'none'")
  const text = await page.text()
  for (const rule of ["connect-src 'none'", "default-src 'none'", "form-action 'none'", "script-src 'self'"]) {
    assert.ok(text.includes(rule))
  }
})

test('only the original dashboard main frame has access to the bridge', () => {
  const mainFrame = { url: dashboard, origin: 'tokenflow://app' }
  const contents = { mainFrame }
  const event = { sender: contents, senderFrame: mainFrame }
  assert.ok(trustedSender(event, contents))
  assert.equal(trustedSender({ ...event, sender: {} }, contents), false)
  assert.equal(trustedSender({ ...event, senderFrame: { url: dashboard } }, contents), false)
  assert.equal(trustedSender({ ...event, senderFrame: null }, contents), false)
  mainFrame.url = 'about:blank'
  assert.equal(trustedSender(event, contents), false)
  mainFrame.url = dashboard
  mainFrame.origin = 'null'
  assert.equal(trustedSender(event, contents), false)
})

test('only valid pricing fields pass between settings and the renderer', () => {
  const item = { tool: 'Codex', model: 'gpt-5.4', rate: { input: 0, cached: 1, output: 2, write: 3, write1h: 4 } }
  assert.deepEqual(cleanRates([{ ...item, private: 'secret', rate: { ...item.rate, text: 'secret' } }]), [item])
  for (const bad of [null, {}, [null], [{ ...item, model: 'private' }], [{ ...item, tool: 'unknown' }],
    ...[NaN, Infinity, -1, '3', 1e7].map(input => [{ ...item, rate: { ...item.rate, input } }])]) {
    assert.throws(() => cleanRates(bad))
  }
})

test('local file operations reject network, device, linked and oversized inputs', async t => {
  for (const path of ['//example.invalid/share/file', '\\\\server\\share\\file', '\\\\?\\C:\\file', 'relative.csv']) {
    await assert.rejects(checkLocalPath(path, { allowMissing: true }), /local file/)
  }
  const base = await fixture(t)
  const dir = join(base, 'dir')
  const linked = join(base, 'linked')
  await mkdir(dir)
  await symlink(dir, linked, 'junction')
  await assert.rejects(writeLocal(join(linked, 'file'), 'x'), /Linked/)
  const file = join(dir, 'file')
  await writeLocal(file, 'abcd')
  await assert.rejects(readLimited(join(linked, 'file'), 4), /Linked/)
  await assert.rejects(readLimited(file, 3), { code: 'EFBIG' })
  assert.equal((await readLimited(file, 4)).toString(), 'abcd')
  const other = join(base, 'other')
  await link(file, other)
  await writeLocal(file, 'updated')
  assert.equal(await readFile(other, 'utf8'), 'abcd')
  assert.equal(await readFile(file, 'utf8'), 'updated')
})

test('import paths, free-form session names and extra text never reach the cache, window or exports', async t => {
  const base = await fixture(t)
  const dir = join(base, 'imports')
  const store = new UsageStore(dir, base)
  const row = { timestamp: '2026-10-15', tool: 'Codex', model: 'gpt-5.4', session: 'private@example.invalid',
    input: 15, output: 2, prompt: 'private text' }
  const preview = store.preview(JSON.stringify([row]), 'C:\\private\\sample.json')
  assert.equal(preview.filename, 'sample.json')
  await store.commit(preview.id)
  const file = join(dir, preview.id + '.json')
  assert.doesNotMatch(await readFile(file, 'utf8'), /private/)
  const scan = createRendererScan(store)
  const snapshot = await scan()
  assert.doesNotMatch(snapshot, /private/)
  const { records } = JSON.parse(snapshot)
  assert.match(records[0].session, /^[0-9a-f]{20}$/)
  const csv = exportActivity(records)
  assert.doesNotMatch(csv, /private|sample\.json/)
  assert.equal(store.preview(csv, 'again.csv').duplicates, 1)
  const legacy = JSON.stringify({ filename: '/private/sample.json', added: Date.now(), records: [row] })
  await writeFile(file, legacy)
  const restored = await scan()
  assert.doesNotMatch(restored, /private/)
  assert.deepEqual(JSON.parse(restored).records, records)
  assert.equal(await readFile(file, 'utf8'), legacy)
  const elsewhere = join(base, 'relocated')
  await rename(dir, elsewhere)
  await symlink(elsewhere, dir, 'junction')
  await assert.rejects(store.remove(preview.id), /Linked/)
  assert.deepEqual((await store.scan()).records, [])
  assert.equal(await readFile(join(elsewhere, preview.id + '.json'), 'utf8'), legacy)
})
