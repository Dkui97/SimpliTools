const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('lumimo', {
  info: () => ipcRenderer.invoke('app:info'),
  spec: () => ipcRenderer.invoke('spec:get'),
  pickImages: () => ipcRenderer.invoke('images:pick'),
  pickFolder: () => ipcRenderer.invoke('folder:pick'),
  addPaths: (paths) => ipcRenderer.invoke('images:add', paths),
  raw: (filePath) => ipcRenderer.invoke('images:raw', filePath),
  defaultOutDir: (paths) => ipcRenderer.invoke('outdir:default', paths),
  pickOutDir: (current) => ipcRenderer.invoke('outdir:pick', current),
  save: (payload) => ipcRenderer.invoke('images:save', payload),
  reveal: (dir) => ipcRenderer.invoke('shell:reveal', dir),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
  win: {
    minimize: () => ipcRenderer.invoke('win:minimize'),
    maximize: () => ipcRenderer.invoke('win:maximize'),
    close: () => ipcRenderer.invoke('win:close'),
    isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
    onMaximizedChanged: (callback) => {
      const listener = (_event, value) => callback(Boolean(value));
      ipcRenderer.on('win:maximized', listener);
      return () => ipcRenderer.removeListener('win:maximized', listener);
    }
  }
});
