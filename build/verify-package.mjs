import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { normalize } from 'node:path'
import { extractFile, getRawHeader } from '@electron/asar'
import { FuseVersion, FuseV1Options, getCurrentFuseWire } from '@electron/fuses'

const archive = 'release/win-unpacked/resources/app.asar'
const localPaths = [homedir(), process.cwd()].map(path => path.replaceAll('\\', '/').toLowerCase())
const required = new Set([
  'package.json', 'desktop/main.mjs', 'desktop/preload.cjs', 'desktop/security.mjs',
  'server/codex.mjs', 'server/codex-cache.mjs', 'server/files.mjs', 'server/imports.mjs',
  'server/logs.mjs', 'server/models.mjs', 'server/store.mjs', 'server/tools.mjs',
  'dist/index.html', 'dist/icon.png', 'dist/mark.svg', 'dist/ThirdPartyNotices.txt',
  'dist/assets/index.js', 'dist/assets/index.css',
  'dist/assets/inter-latin-wght-normal.woff2', 'dist/assets/manrope-latin-wght-normal.woff2',
  'node_modules/papaparse/package.json', 'node_modules/papaparse/papaparse.js',
  'node_modules/papaparse/LICENSE',
])

function verifyFiles(files, prefix = '') {
  for (const [name, entry] of Object.entries(files)) {
    const path = prefix + name
    if (!/^[\w.-]+$/.test(name) || entry.unpacked || 'link' in entry) throw new Error()
    if (entry.files) {
      if (![...required].some(file => file.startsWith(path + '/'))) throw new Error()
      verifyFiles(entry.files, path + '/')
      continue
    }
    // Allow one Vite content hash per expected asset. Reject extras and duplicates.
    const key = prefix === 'dist/assets/' ? path.replace(/-[\w-]{8}(?=\.[^.]+$)/, '') : path
    if (prefix === 'dist/assets/' && key === path) throw new Error()
    if (!required.delete(key)) throw new Error()
    const bytes = extractFile(archive, normalize(path))
    if (!bytes.length || createHash('sha256').update(bytes).digest('hex') !== entry.integrity?.hash) throw new Error()
    // Catch accidental absolute paths, including JSON escapes and file URLs.
    if (/\.(?:m?js|cjs|json|html|txt|svg|css)$/.test(name)) {
      const text = bytes.toString().toLowerCase().replace(/\\+/g, '/').replaceAll('%20', ' ')
      if (localPaths.some(local => text.includes(local))) throw new Error()
    }
    // electron-builder rewrites package manifests for distribution.
    if (name !== 'package.json' && !bytes.equals(readFileSync(path))) throw new Error()
  }
}

let stage = 'removing local build diagnostics'
try {
  // This generated sidecar can include the build machine's full paths.
  rmSync('release/builder-debug.yml', { force: true })
  stage = 'archive content and integrity'
  verifyFiles(getRawHeader(archive).header.files)
  if (required.size) throw new Error()
  stage = 'Electron fuse version'
  const wire = await getCurrentFuseWire('release/win-unpacked/Tokenflow.exe')
  if (wire.version !== FuseVersion.V1) throw new Error()
  for (const [name, state] of Object.entries({
    RunAsNode: '0', EnableNodeOptionsEnvironmentVariable: '0', EnableNodeCliInspectArguments: '0',
    GrantFileProtocolExtraPrivileges: '0', OnlyLoadAppFromAsar: '1', EnableEmbeddedAsarIntegrityValidation: '1',
  })) {
    stage = 'Electron fuse ' + name
    if (wire[FuseV1Options[name]] !== state.charCodeAt(0)) throw new Error()
  }
  console.log('Verified Tokenflow archive contents, file integrity and Electron security fuses.')
} catch {
  console.error('Tokenflow package verification failed during ' + stage + '.')
  process.exitCode = 1
}
