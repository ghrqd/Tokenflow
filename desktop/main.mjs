import { app, BrowserWindow, dialog, ipcMain, nativeTheme, protocol, session } from 'electron'
import { basename, join } from 'node:path'
import { readLimited, writeLocal } from '../server/files.mjs'
import { ImportError } from '../server/imports.mjs'
import { createRendererScan, UsageStore } from '../server/store.mjs'
import { cleanRates, dashboard, ratesLimit, scheme, secureSession, trustedSender } from './security.mjs'

app.setName('Tokenflow')
app.setAppUserModelId('local.tokenflow.dashboard')
app.commandLine.appendSwitch('disable-background-networking')
if (app.isPackaged) {
  for (const name of ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address']) {
    app.commandLine.removeSwitch(name)
  }
}
protocol.registerSchemesAsPrivileged([{ scheme, privileges: { standard: true, secure: true } }])
let win

const appearance = {
  dark: { backgroundColor: '#000000', titleBarOverlay: { color: '#000000', symbolColor: '#efeff4', height: 44 } },
  light: { backgroundColor: '#f7f8fc', titleBarOverlay: { color: '#ffffff', symbolColor: '#353947', height: 44 } },
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app.whenReady().then(createWindow).catch(() => {
    dialog.showErrorBox('Tokenflow', 'Could not open the local dashboard.')
    app.quit()
  })
  app.on('window-all-closed', () => app.quit())
}

async function createWindow() {
  const root = app.getAppPath()
  const themeFile = join(app.getPath('userData'), 'theme.txt')
  const rateFile = join(app.getPath('userData'), 'rates.json')
  const preference = await readLimited(themeFile, 64).catch(() => '')
  const theme = preference.toString().trim() === 'light' ? 'light' : 'dark'
  nativeTheme.themeSource = theme
  const userData = app.getPath('userData')
  const store = new UsageStore(join(userData, 'imports'), undefined, join(userData, 'usage-cache'))
  const settings = session.fromPartition('tokenflow', { cache: false })
  secureSession(settings, join(root, 'dist'))
  win = new BrowserWindow({
    width: 1440, height: 972, minWidth: 870, minHeight: 620, show: false,
    title: 'Tokenflow', autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    ...appearance[theme],
    icon: join(root, 'dist/icon.png'),
    webPreferences: {
      preload: join(root, 'desktop/preload.cjs'), contextIsolation: true,
      sandbox: true, nodeIntegration: false, webviewTag: false, webSecurity: true,
      session: settings, devTools: !app.isPackaged, spellcheck: false, disableDialogs: true,
    },
  })
  win.setMenu(null)
  win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('will-frame-navigate', event => event.preventDefault())
  win.webContents.on('will-redirect', event => event.preventDefault())

  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (!trustedSender(event, win.webContents)) throw Error('Unknown window.')
      try {
        return await fn(...args)
      } catch {
        // Filesystem and parser errors may contain local paths or file contents.
        throw Error('Local operation failed.')
      }
    })
  }
  handle('set-theme', async value => {
    if (value !== 'dark' && value !== 'light') throw Error('Invalid theme.')
    nativeTheme.themeSource = value
    win.setBackgroundColor(appearance[value].backgroundColor)
    win.setTitleBarOverlay(appearance[value].titleBarOverlay)
    try {
      await writeLocal(themeFile, value)
      return true
    } catch {
      return false
    }
  })
  handle('get-rates', async () => {
    try {
      return cleanRates(JSON.parse((await readLimited(rateFile, ratesLimit)).toString('utf8')))
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  })
  handle('save-rates', async rates => {
    await writeLocal(rateFile, JSON.stringify(cleanRates(rates)))
  })
  // Send one string through the sandbox bridge to avoid a costly deep copy
  // of every property on tens of thousands of individual usage records.
  const scan = createRendererScan(store)
  let startupScan
  handle('scan', async revision => {
    if (revision !== undefined && !Number.isSafeInteger(revision)) throw Error('Invalid revision.')
    const initial = startupScan
    startupScan = undefined
    return (await initial) ?? scan(revision)
  })
  handle('preview', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Import token usage', properties: ['openFile'],
      filters: [{ name: 'Usage data', extensions: ['csv', 'json'] }],
    })
    if (result.canceled) return null
    const path = result.filePaths[0]
    if (!/\.(csv|json)$/i.test(path)) return { error: 'Choose a CSV or JSON file.' }
    let text
    try {
      text = (await readLimited(path, 32 * 1024 ** 2)).toString('utf8')
    } catch (error) {
      if (error.code === 'EFBIG') return { error: 'Choose a file up to 32 MB.' }
      return { error: 'Choose a readable local file outside linked folders.' }
    }
    try {
      return store.preview(text, basename(path))
    } catch (error) {
      return { error: error instanceof ImportError ? error.message : 'Could not read this usage file.' }
    }
  })
  handle('commit', id => store.commit(id))
  handle('remove', id => store.remove(id))
  handle('save', async (type, text) => {
    if (typeof text !== 'string' || !['template', 'usage', 'activity'].includes(type)) return false
    const result = await dialog.showSaveDialog(win, {
      title: 'Save CSV', defaultPath: 'tokenflow-' + type + '.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    })
    if (result.canceled || !result.filePath.toLowerCase().endsWith('.csv')) return false
    await writeLocal(result.filePath, '\uFEFF' + text)
    return true
  })
  win.once('ready-to-show', () => win.show())
  const loading = win.loadURL(dashboard)
  // Read usage while Chromium is starting. A failed prefetch is retried by
  // the first renderer request, where normal error reporting is available.
  startupScan = scan().catch(() => null)
  await loading
}
