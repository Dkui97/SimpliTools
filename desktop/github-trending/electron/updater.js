/**
 * 自动更新（electron-updater + GitHub Releases）
 *
 * - 只在打包后生效：开发模式直接返回 dev 状态，避免误触发
 * - 启动后自动检查一次，之后每 6 小时轮询一次
 * - 下载与安装由用户在界面上确认，不静默替换
 */
const { app, BrowserWindow } = require('electron');

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FIRST_CHECK_DELAY_MS = 6000;

const state = {
  status: 'idle',
  version: '',
  percent: 0,
  message: '启动时会自动检查新版本',
  notes: ''
};

let updater = null;
let timer = null;

function snapshot() {
  return { ...state, currentVersion: app.getVersion(), packaged: app.isPackaged };
}

function broadcast() {
  const payload = snapshot();
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('update:status', payload);
  }
}

function setState(patch) {
  Object.assign(state, patch);
  broadcast();
  return snapshot();
}

/** 把 electron-updater 的原始错误压成一句人话 */
function friendly(err) {
  const raw = String(err?.message || err || '未知错误')
    .replace(/\s+/g, ' ')
    .trim();
  if (/ERR_INTERNET_DISCONNECTED|ENOTFOUND|ETIMEDOUT|ECONN|net::/i.test(raw)) {
    return '网络不可用，请检查代理后重试';
  }
  if (/404/.test(raw)) return '更新源没有找到发布版本（404），请先在 GitHub 发布 Release';
  return raw.slice(0, 180);
}

function normalizeNotes(notes) {
  if (!notes) return '';
  if (typeof notes === 'string') return notes.replace(/\s+/g, ' ').trim().slice(0, 300);
  if (Array.isArray(notes)) {
    return notes
      .map((entry) => String(entry?.note || ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);
  }
  return '';
}

function ensureUpdater() {
  if (updater) return updater;

  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    setState({ status: 'error', percent: 0, message: '缺少更新组件（electron-updater 未随包安装）' });
    return null;
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    setState({ status: 'checking', message: '正在检查更新…', percent: 0 });
  });

  autoUpdater.on('update-available', (info) => {
    setState({
      status: 'available',
      version: info?.version || '',
      percent: 0,
      notes: normalizeNotes(info?.releaseNotes),
      message: `发现新版本 ${info?.version || ''}`
    });
  });

  autoUpdater.on('update-not-available', () => {
    setState({ status: 'latest', version: '', percent: 0, notes: '', message: '已是最新版本' });
  });

  autoUpdater.on('download-progress', (progress) => {
    const percent = Math.max(0, Math.min(100, Math.round(progress?.percent || 0)));
    setState({ status: 'downloading', percent, message: `正在下载 ${percent}%` });
  });

  autoUpdater.on('update-downloaded', (info) => {
    setState({
      status: 'downloaded',
      version: info?.version || state.version,
      percent: 100,
      message: '更新已下载，重启后完成安装'
    });
  });

  autoUpdater.on('error', (err) => {
    setState({ status: 'error', percent: 0, message: friendly(err) });
  });

  updater = autoUpdater;
  return updater;
}

async function check() {
  if (!app.isPackaged) {
    return setState({
      status: 'dev',
      percent: 0,
      message: '开发模式不检查更新，安装版启动后会自己检查'
    });
  }

  setState({ status: 'checking', message: '正在检查更新…', percent: 0 });
  const active = ensureUpdater();
  if (!active) return snapshot();
  try {
    await active.checkForUpdates();
  } catch (err) {
    setState({ status: 'error', percent: 0, message: friendly(err) });
  }
  return snapshot();
}

function download() {
  if (!app.isPackaged) return snapshot();
  if (state.status !== 'available') return snapshot();
  const active = ensureUpdater();
  if (!active) return snapshot();
  setState({ status: 'downloading', percent: 0, message: '正在下载 0%' });
  active
    .downloadUpdate()
    .catch((err) => setState({ status: 'error', percent: 0, message: friendly(err) }));
  return snapshot();
}

function install() {
  if (!app.isPackaged) return snapshot();
  if (state.status !== 'downloaded') return snapshot();
  const active = ensureUpdater();
  if (!active) return snapshot();
  // 延迟一拍，先把响应回给渲染进程再退出
  setImmediate(() => active.quitAndInstall(false, true));
  return snapshot();
}

function getState() {
  return snapshot();
}

/** 启动后自动检查，并在打包环境里定时轮询 */
function init() {
  if (!app.isPackaged) return;
  clearTimeout(timer);
  const run = () =>
    check().finally(() => {
      clearTimeout(timer);
      timer = setTimeout(run, CHECK_INTERVAL_MS);
    });
  timer = setTimeout(run, FIRST_CHECK_DELAY_MS);
}

function dispose() {
  clearTimeout(timer);
  timer = null;
}

module.exports = { getState, check, download, install, init, dispose };
