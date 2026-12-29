import { app, BrowserWindow, dialog, ipcMain, nativeTheme, session } from 'electron'
import { basename, join } from 'node:path'
import { readFile, rename, stat, writeFile } from 'node:fs/promises'
import { createRendererScan, UsageStore } from '../server/store.mjs'

app.setName('Tokenflow')
app.setAppUserModelId('local.tokenflow.dashboard')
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
  app.whenReady().then(createWindow)
  app.on('window-all-closed', () => app.quit())
}

async function createWindow() {
  const root = app.getAppPath()
  const themeFile = join(app.getPath('userData'), 'theme.txt')
  const rateFile = join(app.getPath('userData'), 'rates.json')
  const preference = await readFile(themeFile, 'utf8').catch(() => '')
  const theme = preference.trim() === 'light' ? 'light' : 'dark'
  nativeTheme.themeSource = theme
  const userData = app.getPath('userData')
  const store = new UsageStore(join(userData, 'imports'), undefined, join(userData, 'usage-cache'))
  const settings = session.defaultSession
  settings.setPermissionRequestHandler((_contents, _name, allow) => allow(false))
  settings.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true }))
  win = new BrowserWindow({
    width: 1440, height: 972, minWidth: 870, minHeight: 620, show: false,
    title: 'Tokenflow', autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    ...appearance[theme],
    icon: join(root, 'dist/icon.png'),
    webPreferences: {
      preload: join(root, 'desktop/preload.cjs'), contextIsolation: true,
      sandbox: true, nodeIntegration: false, webviewTag: false,
    },
  })
  win.setMenu(null)
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', event => event.preventDefault())

  function handle(channel, fn) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (event.senderFrame !== win.webContents.mainFrame) throw Error('Unknown window.')
      return fn(...args)
    })
  }
  handle('set-theme', async value => {
    if (value !== 'dark' && value !== 'light') throw Error('Invalid theme.')
    nativeTheme.themeSource = value
    win.setBackgroundColor(appearance[value].backgroundColor)
    win.setTitleBarOverlay(appearance[value].titleBarOverlay)
    try {
      await writeFile(themeFile, value, 'utf8')
      return true
    } catch {
      return false
    }
  })
  handle('get-rates', async () => {
    try {
      return JSON.parse(await readFile(rateFile, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  })
  handle('save-rates', async rates => {
    const text = JSON.stringify(rates)
    if (!Array.isArray(rates) || text.length > 1024 * 1024) throw Error('Invalid rates.')
    await writeFile(rateFile + '.tmp', text, 'utf8')
    await rename(rateFile + '.tmp', rateFile)
  })
  // Send one string through the sandbox bridge to avoid a costly deep copy
  // of every property on tens of thousands of individual usage records.
  const scan = createRendererScan(store)
  let startupScan
  handle('scan', async revision => {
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
    let text
    try {
      if ((await stat(path)).size > 32 * 1024 ** 2) return { error: 'Choose a file up to 32 MB.' }
      text = await readFile(path, 'utf8')
    } catch {
      return { error: 'Could not open the selected file.' }
    }
    try {
      return store.preview(text, basename(path))
    } catch (error) {
      return { error: error.message }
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
    await writeFile(result.filePath, '\uFEFF' + text, 'utf8')
    return true
  })
  win.once('ready-to-show', () => win.show())
  const loading = win.loadFile(join(root, 'dist/index.html'))
  // Read usage while Chromium is starting. A failed prefetch is retried by
  // the first renderer request, where normal error reporting is available.
  startupScan = scan().catch(() => null)
  await loading
}
