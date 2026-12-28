const { app, shell } = require('electron')
const { existsSync, statSync } = require('original-fs')
const { join, resolve } = require('node:path')
const { productName, build } = require('../package.json')

function refreshShortcut() {
  // The portable wrapper extracts the entire runtime on every launch.
  // electron-builder already produces this ready-to-run copy alongside it.
  const cwd = resolve(__dirname, '..', build.directories.output, 'win-unpacked')
  const target = join(cwd, productName + '.exe')
  for (const path of [target, join(cwd, 'resources', 'app.asar')]) {
    const file = statSync(path)
    if (!file.isFile() || !file.size) throw new Error('Incomplete desktop build at ' + path)
  }

  // The Windows desktop can be redirected, including to OneDrive.
  const path = join(app.getPath('desktop'), productName + '.lnk')
  const details = {
    target, cwd, args: '', icon: target, iconIndex: 0,
    description: productName + ' - AI token usage dashboard',
    appUserModelId: build.appId,
  }
  const operation = existsSync(path) ? 'update' : 'create'
  if (!shell.writeShortcutLink(path, operation, details)) {
    throw new Error('Could not ' + operation + ' ' + path)
  }
  const saved = shell.readShortcutLink(path)
  for (const key of Object.keys(details)) {
    if (saved[key] !== details[key]) throw new Error('Shortcut verification failed for ' + key)
  }
  console.log('Verified ' + path + ' -> ' + saved.target)
}

app.whenReady().then(() => {
  refreshShortcut()
  app.exit(0)
}).catch(error => {
  console.error(error.message)
  app.exit(1)
})
