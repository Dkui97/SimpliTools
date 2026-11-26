const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (value) => ipcRenderer.invoke('settings:set', value)
  },
  cache: {
    get: () => ipcRenderer.invoke('cache:get'),
    set: (payload) => ipcRenderer.invoke('cache:set', payload),
    clear: () => ipcRenderer.invoke('cache:clear')
  },
  trending: (options) => ipcRenderer.invoke('trending:fetch', options),
  meta: (items) => ipcRenderer.invoke('meta:fetch', items),
  ideas: (idea) => ipcRenderer.invoke('ideas:search', idea),
  ai: {
    status: () => ipcRenderer.invoke('ai:status'),
    test: (settings) => ipcRenderer.invoke('ai:test', settings),
    models: (options) => ipcRenderer.invoke('ai:models', options),
    summary: (payload) => ipcRenderer.invoke('ai:summary', payload),
    enrich: (items) => ipcRenderer.invoke('ai:enrich', items)
  },
  updates: {
    state: () => ipcRenderer.invoke('update:state'),
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    onStatus: (handler) => {
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on('update:status', listener);
      return () => ipcRenderer.removeListener('update:status', listener);
    }
  },
  openExternal: (url) => ipcRenderer.invoke('open:external', url),
  copy: (text) => ipcRenderer.invoke('clipboard:write', text),
  theme: {
    set: (theme) => ipcRenderer.invoke('theme:set', theme)
  }
});
