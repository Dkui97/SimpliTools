const { app, BrowserWindow, ipcMain, shell, Menu, clipboard, net, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const fsp = fs.promises;

// 产品改名后仍沿用旧的数据目录，避免升级时丢掉设置与缓存
app.setPath('userData', path.join(app.getPath('appData'), 'SimpliTools'));

const DEFAULT_SETTINGS = {
  theme: 'light',
  aiEnabled: true,
  provider: 'workbuddy',
  workbuddyModel: 'auto',
  endpoint: '',
  apiKey: '',
  model: '',
  reasoningEffort: 'medium',
  since: 'daily',
  language: '',
  idea: {
    minStars: 50,
    excludeWords: '',
    license: '',
    licensePolicy: 'mark'
  }
};

const THEME_COLORS = {
  light: { bg: '#f5f7fb', symbol: '#334155' },
  dark: { bg: '#0f172a', symbol: '#94a3b8' }
};

function resolveTheme(theme) {
  if (theme === 'dark' || theme === 'light') return theme;
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
}

function applyTheme(theme, win) {
  nativeTheme.themeSource = theme === 'dark' || theme === 'light' ? theme : 'system';
  const colors = THEME_COLORS[resolveTheme(theme)];
  if (!win || win.isDestroyed()) return;
  win.setBackgroundColor(colors.bg);
  win.setTitleBarOverlay({ color: colors.bg, symbolColor: colors.symbol, height: 40 });
}

const store = {
  settings: { ...DEFAULT_SETTINGS },
  snapshot: null,
  metaCache: {},
  classCache: {},
  transCache: {}
};

const dataFile = () => path.join(app.getPath('userData'), 'data.json');

async function loadStore() {
  try {
    const raw = JSON.parse(await fsp.readFile(dataFile(), 'utf8'));
    if (raw && typeof raw === 'object') {
      if (raw.settings) {
        store.settings = {
          ...DEFAULT_SETTINGS,
          ...raw.settings,
          idea: { ...DEFAULT_SETTINGS.idea, ...(raw.settings.idea || {}) }
        };
      }
      if (raw.snapshot) store.snapshot = raw.snapshot;
      if (raw.metaCache) store.metaCache = raw.metaCache;
      if (raw.classCache) store.classCache = raw.classCache;
      if (raw.transCache) store.transCache = raw.transCache;
    }
  } catch {
    /* 首次启动没有数据文件 */
  }
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fsp.writeFile(dataFile(), JSON.stringify(store), 'utf8').catch(() => {});
  }, 250);
}

/* ---------------- 网络 ---------------- */

const UA = 'SimpliTools/1.0 (+https://github.com)';

async function fetchTrendingHtml(since, language) {
  const langPath = language ? `/${encodeURIComponent(language)}` : '';
  const url = `https://github.com/trending${langPath}?since=${encodeURIComponent(since)}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' }
  });
  if (!res.ok) throw new Error(`GitHub 返回 ${res.status}`);
  return { html: await res.text(), url };
}

const SEARCH_API = 'https://api.github.com/search/repositories';
const TOP_LIMIT = 30;
// GitHub 搜索只允许访问前 1000 条结果，30 条/页 => 最多 10 页
const TOP_MAX_PAGES = 10;
// 混合分页：今日/本周/本月首屏用官方榜单，第 2 页起用搜索接口在相近时间窗内补充
const SINCE_WINDOW_DAYS = { daily: 1, weekly: 7, monthly: 30 };
const SEARCH_MIN_STARS = { all: 1000, daily: 100, weekly: 100, monthly: 100 };

function daysAgoDate(days) {
  return new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
}

/**
 * 分页数据源：按时间窗近似 trending 语义，结果结构与 parseTrending 保持一致。
 * @param {{since?:string, language?:string, searchPage?:number, rankPage?:number, exclude?:string[]}} options
 */
async function fetchSearchRepos(options = {}) {
  const { since = 'all', language = '', exclude = [] } = options;
  const searchPage = Math.min(Math.max(Math.floor(Number(options.searchPage)) || 1, 1), TOP_MAX_PAGES);
  const rankPage = Math.min(Math.max(Math.floor(Number(options.rankPage)) || searchPage, 1), TOP_MAX_PAGES);

  const filters = [`stars:>${SEARCH_MIN_STARS[since] ?? 100}`];
  const days = SINCE_WINDOW_DAYS[since];
  if (days) filters.push(`pushed:>${daysAgoDate(days)}`);
  if (language) filters.push(`language:${language}`);

  const url = `${SEARCH_API}?q=${encodeURIComponent(filters.join(' '))}&sort=stars&order=desc&per_page=${TOP_LIMIT}&page=${searchPage}`;

  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    }
  });

  if (!res.ok) {
    if (res.status === 403 || res.status === 429) throw new Error('GitHub 搜索限流，请稍后再试');
    throw new Error(`GitHub 返回 ${res.status}`);
  }

  const data = await res.json();
  // 首屏是官方榜单，补充页要排除已经出现过的仓库
  const excluded = new Set((exclude || []).map((name) => String(name).toLowerCase()));

  const items = (data.items || [])
    .map((item, index) => ({
      rank: (rankPage - 1) * TOP_LIMIT + index + 1,
      fullName: item.full_name,
      owner: item.owner?.login || String(item.full_name || '').split('/')[0],
      name: item.name || '',
      url: item.html_url || `https://github.com/${item.full_name}`,
      description: (item.description || '').trim(),
      language: item.language || '',
      color: '',
      totalStars: item.stargazers_count || 0,
      forks: item.forks_count || 0,
      todayStars: 0,
      meta: {
        createdAt: item.created_at || null,
        pushedAt: item.pushed_at || null,
        archived: !!item.archived,
        topics: Array.isArray(item.topics) ? item.topics : []
      }
    }))
    .filter((item) => !excluded.has(item.fullName.toLowerCase()));

  return {
    items,
    page: rankPage,
    totalCount: Number(data.total_count) || 0,
    source: 'search',
    // 补充页可能因去重变少，但只要有结果就还能继续翻
    hasMore: items.length > 0 && rankPage < TOP_MAX_PAGES
  };
}

async function mapLimit(list, limit, worker) {
  const out = [];
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (index < list.length) {
      const current = index++;
      out[current] = await worker(list[current], current);
    }
  });
  await Promise.all(runners);
  return out;
}

async function fetchRepoMeta(items) {
  const meta = {};
  const pending = [];
  for (const item of items) {
    const cached = store.metaCache[item.fullName];
    if (cached) meta[item.fullName] = cached;
    else pending.push(item.fullName);
  }

  let rateLimited = false;
  const targets = pending.slice(0, 30);

  await mapLimit(targets, 4, async (fullName) => {
    if (rateLimited) return;
    try {
      const res = await fetch(`https://api.github.com/repos/${fullName}`, {
        headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' }
      });
      if (res.status === 403 || res.status === 429) {
        rateLimited = true;
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      const entry = {
        createdAt: data.created_at || null,
        pushedAt: data.pushed_at || null,
        archived: !!data.archived,
        topics: Array.isArray(data.topics) ? data.topics : []
      };
      meta[fullName] = entry;
      store.metaCache[fullName] = entry;
    } catch {
      /* 单个失败不影响整体 */
    }
  });

  if (targets.length) scheduleSave();
  return { meta, rateLimited };
}

/* ---------------- IPC ---------------- */

function registerIpc() {
  ipcMain.handle('settings:get', () => store.settings);
  ipcMain.handle('settings:set', (_event, next) => {
    const incoming = next || {};
    store.settings = {
      ...DEFAULT_SETTINGS,
      ...incoming,
      idea: { ...DEFAULT_SETTINGS.idea, ...(incoming.idea || store.settings.idea || {}) }
    };
    scheduleSave();
    return store.settings;
  });

  ipcMain.handle('cache:get', () => ({
    snapshot: store.snapshot,
    classCache: store.classCache,
    transCache: store.transCache
  }));

  ipcMain.handle('cache:set', (_event, payload) => {
    if (payload?.snapshot !== undefined) store.snapshot = payload.snapshot;
    if (payload?.classCache) store.classCache = payload.classCache;
    if (payload?.transCache) store.transCache = payload.transCache;
    scheduleSave();
    return true;
  });

  ipcMain.handle('cache:clear', () => {
    store.snapshot = null;
    store.metaCache = {};
    store.classCache = {};
    store.transCache = {};
    require('./idea-cache').clear();
    scheduleSave();
    return true;
  });

  ipcMain.handle(
    'trending:fetch',
    async (_event, { since = 'daily', language = '', page = 1, exclude = [] } = {}) => {
      const current = Math.min(Math.max(Math.floor(Number(page)) || 1, 1), TOP_MAX_PAGES);

      // 混合分页：首屏保留官方 Trending 榜单（含「今日 +N」），第 2 页起改用搜索接口补充
      if (current === 1 && since !== 'all') {
        return {
          source: 'html',
          page: 1,
          hasMore: TOP_MAX_PAGES > 1,
          ...(await fetchTrendingHtml(since, language))
        };
      }

      return fetchSearchRepos({
        since,
        language,
        searchPage: current,
        rankPage: current,
        exclude
      });
    }
  );

  ipcMain.handle('meta:fetch', async (_event, items = []) => fetchRepoMeta(items));

  ipcMain.handle('update:state', () => require('./updater').getState());
  ipcMain.handle('update:check', () => require('./updater').check());
  ipcMain.handle('update:download', () => require('./updater').download());
  ipcMain.handle('update:install', () => require('./updater').install());

  ipcMain.handle('ai:status', async () => {
    const ai = require('./ai');
    return ai.status(store.settings);
  });

  // 连接自检：允许用设置面板里尚未保存的草稿参数
  ipcMain.handle('ai:test', async (_event, override = {}) => {
    const ai = require('./ai');
    return ai.test({ ...store.settings, ...(override || {}) });
  });

  // 拉取真实模型列表（含倍率与徽标），force=true 跳过 5 分钟缓存
  ipcMain.handle('ai:models', async (_event, { force = false, settings = {} } = {}) => {
    const ai = require('./ai');
    return ai.listModels({ ...store.settings, ...(settings || {}) }, { force: Boolean(force) });
  });

  // 按需生成单个仓库的中文概述（用户点按钮才调用）
  ipcMain.handle('ai:summary', async (_event, { repo, force = false } = {}) => {
    const ai = require('./ai');
    return ai.summarize(repo, store.settings, { force: Boolean(force) });
  });

  ipcMain.handle('ai:enrich', async (_event, items = []) => {
    const ai = require('./ai');
    const result = await ai.enrich(items, store.settings, {
      classCache: store.classCache,
      transCache: store.transCache
    });
    if (result.classCache) store.classCache = result.classCache;
    if (result.transCache) store.transCache = result.transCache;
    scheduleSave();
    return result;
  });

  ipcMain.handle('open:external', async (_event, url) => {
    if (typeof url === 'string' && /^https:\/\//i.test(url)) await shell.openExternal(url);
    return true;
  });

  ipcMain.handle('clipboard:write', (_event, text) => {
    clipboard.writeText(String(text ?? ''));
    return true;
  });

  ipcMain.handle('theme:set', (event, theme) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    applyTheme(theme, win);
    return { dark: resolveTheme(theme) === 'dark' };
  });

  ipcMain.handle('ideas:search', async (_event, idea) => {
    const ideas = require('./ideas');
    return ideas.search(idea, store.settings);
  });
}

/* ---------------- 窗口 ---------------- */

let mainWindow = null;

function createWindow() {
  const colors = THEME_COLORS[resolveTheme(store.settings.theme)];

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: colors.bg,
    show: false,
    title: 'GitHub排行榜',
    // 窗口与任务栏图标（打包后由 electron-builder 用 build/icon.png 生成 exe 图标）
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: colors.bg,
      symbolColor: colors.symbol,
      height: 40
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  // 渲染进程的报错原本只会出现在 DevTools 里，转发到主进程终端便于排查白屏
  mainWindow.webContents.on('console-message', (...args) => {
    const detail = args[1] && typeof args[1] === 'object' ? args[1] : null;
    if (detail) {
      if (detail.level === 'error' || detail.level === 'warning') {
        console.error(`[renderer:${detail.level}] ${detail.message} (${detail.sourceId}:${detail.lineNumber})`);
      }
    } else if (args[1] >= 2) {
      console.error(`[renderer] ${args[2]} (${args[4]}:${args[3]})`);
    }
  });

  mainWindow.webContents.on('did-fail-load', (_event, code, desc, url) => {
    console.error(`[renderer] 页面加载失败 ${code} ${desc} ${url}`);
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[renderer] 渲染进程退出 reason=${details.reason} exitCode=${details.exitCode}`);
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // 应用菜单被移除后默认的刷新/开发者工具快捷键失效，这里手动补上
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const key = String(input.key || '').toLowerCase();

    if (key === 'r' && ctrl) {
      event.preventDefault();
      // Ctrl+Shift+R 忽略缓存强制刷新，改样式后能立刻看到效果
      if (input.shift) mainWindow.webContents.reloadIgnoringCache();
      else mainWindow.webContents.reload();
      return;
    }

    if (key === 'f5') {
      event.preventDefault();
      if (input.shift) mainWindow.webContents.reloadIgnoringCache();
      else mainWindow.webContents.reload();
      return;
    }

    if ((key === 'i' && ctrl && input.shift) || key === 'f12') {
      event.preventDefault();
      mainWindow.webContents.toggleDevTools();
    }
  });

  mainWindow.once('ready-to-show', () => {
    applyTheme(store.settings.theme, mainWindow);
    mainWindow.show();
  });

  // 兜底：ready-to-show 因故未触发时也要把窗口显示出来，避免进程活着但界面永远隐藏
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      console.warn('[window] ready-to-show 未触发，强制显示窗口');
      mainWindow.show();
    }
  }, 2500);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    // Windows 任务栏按 AppUserModelId 归组，缺少时会退回 Electron 默认图标
    if (process.platform === 'win32') app.setAppUserModelId('com.simplitools.trending');

    // 走 Chromium 网络栈：自动使用系统证书与系统代理，避免 Node fetch 的 TLS 校验失败
    globalThis.fetch = (input, init) => net.fetch(typeof input === 'string' ? input : String(input), init);

    await loadStore();
    registerIpc();
    createWindow();

    // 安装版启动后自动检查更新（开发模式由 updater 内部忽略）
    require('./updater').init();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((err) => {
    console.error('[startup] 启动失败:', err);
    if (!mainWindow) createWindow();
  });

  app.on('before-quit', () => {
    require('./updater').dispose();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
