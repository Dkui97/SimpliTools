const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;

const ROOT = path.join(__dirname, '..');
const SPEC_PATH = path.join(ROOT, 'spec.json');

const IMG_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp']);
const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp'
};

/* ---------------- 工具 ---------------- */

function naturalKey(name) {
  return name
    .toLowerCase()
    .split(/(\d+)/)
    .filter(Boolean)
    .map((t) => (/^\d+$/.test(t) ? Number(t) : t));
}

function compareNatural(a, b) {
  const ka = naturalKey(a);
  const kb = naturalKey(b);
  const len = Math.min(ka.length, kb.length);
  for (let i = 0; i < len; i += 1) {
    if (ka[i] === kb[i]) continue;
    return ka[i] < kb[i] ? -1 : 1;
  }
  return ka.length - kb.length;
}

async function collectImages(paths) {
  const found = [];
  for (const p of paths) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) continue;
    let stat;
    try {
      stat = await fsp.stat(p);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      let entries = [];
      try {
        entries = await fsp.readdir(p, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (!IMG_EXT.has(path.extname(entry.name).toLowerCase())) continue;
        found.push(path.join(p, entry.name));
      }
    } else if (IMG_EXT.has(path.extname(p).toLowerCase())) {
      found.push(p);
    }
  }
  return found.sort((a, b) => compareNatural(path.basename(a), path.basename(b)));
}

async function describeImage(filePath) {
  const stat = await fsp.stat(filePath);
  const buf = await fsp.readFile(filePath);
  const image = nativeImage.createFromBuffer(buf);
  const empty = image.isEmpty();
  const size = empty ? [0, 0] : [image.getSize().width, image.getSize().height];
  let thumb;
  if (empty) {
    const mime = MIME[path.extname(filePath).toLowerCase()] || 'image/jpeg';
    thumb = `data:${mime};base64,${buf.toString('base64')}`;
  } else if (size[0] > 220) {
    thumb = image.resize({ width: 220, quality: 'good' }).toDataURL();
  } else {
    thumb = image.toDataURL();
  }
  return {
    path: filePath,
    name: path.basename(filePath),
    dir: path.dirname(filePath),
    size,
    bytes: stat.size,
    thumb
  };
}

async function describeAll(paths) {
  const files = await collectImages(paths);
  const items = [];
  for (const file of files) {
    try {
      items.push(await describeImage(file));
    } catch {
      /* 单张读取失败不影响其余 */
    }
  }
  return items;
}

function defaultOutDir(paths) {
  const dirs = [...new Set(paths.filter((p) => typeof p === 'string').map((p) => path.dirname(p)))];
  if (!dirs.length) return '';
  if (dirs.length === 1) return path.join(path.dirname(dirs[0]), '出图');

  const segments = dirs.map((dir) => dir.split(path.sep));
  let common = segments[0];
  for (const seg of segments.slice(1)) {
    let i = 0;
    while (i < common.length && i < seg.length && common[i].toLowerCase() === seg[i].toLowerCase()) {
      i += 1;
    }
    common = common.slice(0, i);
  }
  const base = common.join(path.sep) || path.parse(dirs[0]).root;
  return path.join(base, '出图');
}

function dataUrlFor(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME[ext];
  if (!mime) throw new Error('不支持的格式: ' + ext);
  return fsp.readFile(filePath).then((buf) => `data:${mime};base64,${buf.toString('base64')}`);
}

/* ---------------- 窗口 ---------------- */

let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1080,
    height: 740,
    minWidth: 940,
    minHeight: 640,
    frame: false,
    backgroundColor: '#F2F2F7',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });

  const win = mainWindow;
  win.on('maximize', () => win.webContents.send('win:maximized', true));
  win.on('unmaximize', () => win.webContents.send('win:maximized', false));

  mainWindow.loadFile(path.join(ROOT, 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/* ---------------- IPC ---------------- */

const senderWindow = (event) => BrowserWindow.fromWebContents(event.sender) || mainWindow;

ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  platform: process.platform
}));

ipcMain.handle('spec:get', async () => JSON.parse(await fsp.readFile(SPEC_PATH, 'utf8')));

ipcMain.handle('images:pick', async (event) => {
  const result = await dialog.showOpenDialog(senderWindow(event), {
    title: '选择商品图片',
    buttonLabel: '添加',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp'] }]
  });
  if (result.canceled) return { items: [], canceled: true };
  return { items: await describeAll(result.filePaths), canceled: false };
});

ipcMain.handle('folder:pick', async (event) => {
  const result = await dialog.showOpenDialog(senderWindow(event), {
    title: '选择图片文件夹',
    buttonLabel: '添加',
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled) return { items: [], canceled: true };
  return { items: await describeAll(result.filePaths), canceled: false };
});

ipcMain.handle('images:add', async (_event, paths) => describeAll(Array.isArray(paths) ? paths : []));

ipcMain.handle('images:raw', async (_event, filePath) => dataUrlFor(filePath));

ipcMain.handle('outdir:default', (_event, paths) => defaultOutDir(Array.isArray(paths) ? paths : []));

ipcMain.handle('outdir:pick', async (event, current) => {
  const result = await dialog.showOpenDialog(senderWindow(event), {
    title: '选择出图文件夹',
    buttonLabel: '使用此文件夹',
    defaultPath: current || app.getPath('pictures'),
    properties: ['openDirectory', 'createDirectory']
  });
  if (result.canceled || !result.filePaths.length) return '';
  return result.filePaths[0];
});

ipcMain.handle('images:save', async (_event, payload) => {
  const { dir, name, dataUrl } = payload || {};
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) throw new Error('输出目录无效');
  if (typeof name !== 'string' || !name) throw new Error('文件名无效');

  const target = path.join(dir, path.basename(name));
  if (!payload.overwrite && fs.existsSync(target)) {
    return { status: 'skipped', path: target };
  }

  const base64 = String(dataUrl || '').split(',')[1] || '';
  if (!base64) throw new Error('图片数据为空');

  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(target, Buffer.from(base64, 'base64'));
  return { status: 'saved', path: target };
});

ipcMain.handle('shell:reveal', async (_event, dir) => {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return '目录无效';
  try {
    await fsp.mkdir(dir, { recursive: true });
  } catch {
    /* 打不开时交给 openPath 报错 */
  }
  return shell.openPath(dir);
});

ipcMain.handle('win:is-maximized', () => Boolean(mainWindow?.isMaximized()));
ipcMain.handle('win:minimize', () => mainWindow?.minimize());
ipcMain.handle('win:maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});
ipcMain.handle('win:close', () => mainWindow?.close());
