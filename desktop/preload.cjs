const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('tokenflow', {
  setTheme: value => ipcRenderer.invoke('set-theme', value),
  getRates: () => ipcRenderer.invoke('get-rates'),
  saveRates: rates => ipcRenderer.invoke('save-rates', rates),
  scan: () => ipcRenderer.invoke('scan'),
  preview: () => ipcRenderer.invoke('preview'),
  commit: id => ipcRenderer.invoke('commit', id),
  remove: id => ipcRenderer.invoke('remove', id),
  save: (type, text) => ipcRenderer.invoke('save', type, text),
})
