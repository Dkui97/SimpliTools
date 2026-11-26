import { CATEGORIES, CATEGORY_MAP, localClassify } from './lib/taxonomy.js';
import { parseTrending } from './lib/trending.js';

const BUILTIN_MODELS = ['auto', 'deepseek-v4-flash', 'deepseek-v4-pro', 'glm-5.2', 'kimi-k2.7'];
const SINCE_LABEL = { daily: '今日热门', weekly: '本周热门', monthly: '本月热门', all: '全部热门' };
// 与主进程 TOP_MAX_PAGES 保持一致：30 条/页 × 10 页 = 300 条
const PAGE_LIMIT = 10;
const CATEGORY_ORDER = new Map(CATEGORIES.map((item, index) => [item.id, index]));

const state = {
  settings: null,
  snapshot: null,
  categories: {},
  translations: {},
  ai: null,
  // AI 运行期调用失败后置位，成功后重新拉取一次连接状态
  aiDown: false,
  update: { status: 'idle', version: '', percent: 0, message: '', currentVersion: '' },
  // 真实模型清单独立保存，避免被 ai:status 的兜底列表覆盖
  models: [],
  modelsLoading: false,
  // 项目概述：fullName → { status, data, error }，只在用户点按钮时填充
  summaries: {},
  // 概述卡片展开状态，切换仓库时保持一致
  summaryOpen: true,
  loading: false,
  error: '',
  filter: { q: '', category: 'all', onlyNew: false, sort: 'stars' },
  selected: '',
  providerDraft: 'workbuddy',
  mode: 'trending',
  idea: {
    text: '',
    result: null,
    loading: false,
    error: '',
    filters: { minStars: 50, excludeWords: '' }
  }
};

const els = {};
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

function $(id) {
  return document.getElementById(id);
}

function resolveTheme(theme) {
  if (theme === 'dark' || theme === 'light') return theme;
  return darkMedia.matches ? 'dark' : 'light';
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = resolveTheme(theme);
  syncThemeButtons();
}

function syncThemeButtons() {
  const theme = state.settings?.theme || 'light';
  for (const btn of els.themeGroup?.querySelectorAll('button[data-theme]') || []) {
    btn.classList.toggle('active', btn.dataset.theme === theme);
  }
}

function syncEffortButtons() {
  const effort = state.settings?.reasoningEffort || 'medium';
  for (const btn of els.effortGroup?.querySelectorAll('button[data-effort]') || []) {
    btn.classList.toggle('active', btn.dataset.effort === effort);
  }
}

function cacheEls() {
  const ids = [
    'search',
    'refresh',
    'settings-btn',
    'ai-chip',
    'since-group',
    'since-block',
    'language',
    'language-block',
    'cat-nav',
    'cache-text',
    'page-title',
    'page-sub',
    'only-new',
    'sort',
    'idea-btn',
    'idea-panel',
    'idea-input',
    'idea-go',
    'idea-cancel',
    'idea-hint',
    'idea-min-stars',
    'idea-exclude',
    'idea-meta',
    'back-trending',
    'pager',
    'page-prev',
    'page-next',
    'page-jump',
    'page-jump-wrap',
    'pager-hint',
    'list',
    'detail',
    'scrim',
    'settings',
    'settings-close',
    'theme-group',
    'ai-enabled',
    'provider-list',
    'wb-box',
    'wb-model',
    'wb-model-note',
    'wb-refresh',
    'ai-test',
    'ai-test-text',
    'app-version',
    'update-box',
    'update-check',
    'update-status',
    'update-progress',
    'update-bar',
    'update-actions',
    'update-action',
    'effort-group',
    'wb-hint',
    'manual-box',
    'endpoint',
    'endpoint-error',
    'model',
    'api-key',
    'cache-clear',
    'settings-save',
    'toast'
  ];
  for (const id of ids) els[id.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = $(id);
}

/* ---------------- 工具 ---------------- */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function formatNum(value) {
  const num = Number(value) || 0;
  return num.toLocaleString('en-US');
}

function formatRelative(iso) {
  if (!iso) return '未知';
  const diff = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diff) || diff < 0) return '未知';
  const days = Math.floor(diff / 86400000);
  if (days <= 0) return '今天';
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(months / 12)} 年前`;
}

function isNewRepo(item) {
  const createdAt = item.meta?.createdAt || item.stats?.createdAt;
  if (!createdAt) return false;
  return Date.now() - new Date(createdAt).getTime() < 30 * 86400000;
}

function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

let toastTimer = null;
function toast(text) {
  els.toast.textContent = text;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 2200);
}

/* ---------------- 数据 ---------------- */

function isIdeaMode() {
  return state.mode === 'ideas';
}

/** 「全部」和搜索补充页（第 2 页起）没有当日增量，改用总星标 */
function isTotalMetric() {
  return (
    isIdeaMode() ||
    state.settings?.since === 'all' ||
    (state.snapshot?.page || 1) > 1
  );
}

function currentItems() {
  if (isIdeaMode()) return state.idea.result?.items || [];
  return state.snapshot?.items || [];
}

const localCategories = new Map();

function categoryOf(item) {
  const known = state.categories[item.fullName];
  if (known) return known;

  if (!localCategories.has(item.fullName)) {
    const guess = localClassify({
      name: item.name,
      description: item.description,
      topics: item.meta?.topics || []
    });
    localCategories.set(item.fullName, guess?.category || 'other');
  }
  return localCategories.get(item.fullName);
}

function descriptionOf(item) {
  return state.translations[item.fullName] || item.description || '';
}

function visibleItems() {
  const { q, category, onlyNew, sort } = state.filter;
  const keyword = q.trim().toLowerCase();

  let items = currentItems().filter((item) => {
    if (category !== 'all' && categoryOf(item) !== category) return false;
    if (onlyNew && !isNewRepo(item)) return false;
    if (!keyword) return true;
    return (
      item.fullName.toLowerCase().includes(keyword) ||
      (item.description || '').toLowerCase().includes(keyword) ||
      descriptionOf(item).toLowerCase().includes(keyword)
    );
  });

  if (isIdeaMode()) {
    // 想法检索结果按收藏人数（Star）倒序，同分时用相似度兜底
    return [...items].sort(
      (a, b) =>
        (b.stats?.stars || 0) - (a.stats?.stars || 0) ||
        (b.score?.total || 0) - (a.score?.total || 0)
    );
  }

  const sorters = {
    stars: (a, b) => b.todayStars - a.todayStars || b.totalStars - a.totalStars,
    total: (a, b) => b.totalStars - a.totalStars,
    name: (a, b) => a.fullName.localeCompare(b.fullName)
  };
  items = [...items].sort(sorters[sort] || sorters.stars);
  return items;
}

async function loadSettings() {
  state.settings = await window.api.settings.get();
  state.providerDraft = state.settings.provider || 'workbuddy';
  els.aiEnabled.checked = state.settings.aiEnabled !== false;
  els.language.value = state.settings.language || '';
  setSince(state.settings.since || 'daily', false);
  applyTheme(state.settings.theme || 'light');
  syncEffortButtons();
}

async function loadAiStatus() {
  try {
    state.ai = await window.api.ai.status();
  } catch {
    state.ai = { available: false, label: 'AI 不可用', models: BUILTIN_MODELS };
  }
  renderAiChip();
}

function renderAiChip() {
  const chip = els.aiChip;
  chip.classList.remove('ok', 'warn');
  if (!state.settings?.aiEnabled) {
    chip.textContent = 'AI 已关闭';
    chip.classList.add('warn');
    return;
  }
  const ai = state.ai;
  if (!ai) {
    chip.textContent = '检测中';
    return;
  }
  if (ai.available) {
    chip.textContent = ai.label.replace('WorkBuddy · ', 'AI · ');
    chip.classList.add('ok');
    chip.title = ai.detail || ai.label;
  } else {
    chip.textContent = 'AI 未连接';
    chip.classList.add('warn');
    chip.title = ai.detail || ai.label;
  }
}

async function fetchData({ force = false, page: pageArg } = {}) {
  if (state.loading) return;

  state.selected = '';

  const since = state.settings.since || 'daily';
  const language = state.settings.language || '';
  // 第 1 页是 GitHub 官方榜单，第 2 页起用搜索接口按星标补充
  const page = Math.max(1, Number(pageArg ?? state.snapshot?.page ?? 1) || 1);
  const cached = state.snapshot;

  const sameDay = cached && dayKey(new Date(cached.fetchedAt)) === dayKey();
  const sameQuery =
    cached && cached.since === since && cached.language === language && (cached.page || 1) === page;

  if (!force && cached && sameDay && sameQuery) {
    renderAll();
    return;
  }

  state.loading = true;
  state.error = '';
  els.refresh.classList.add('spinning');
  renderSkeleton();

  try {
    // 首屏仓库名作为去重基线，避免补充页和官方榜单重复
    const baseline = state.snapshot?.baseline;
    const exclude =
      page > 1 && baseline?.since === since && baseline?.language === language
        ? baseline.names || []
        : [];

    const payload = await window.api.trending({ since, language, page, exclude });
    const items = payload.items || parseTrending(payload.html || '');

    if (!items.length) {
      throw new Error(
        page > 1 ? '没有更多可补充的仓库了' : '页面结构可能变了，没有解析到仓库'
      );
    }

    // 搜索接口会带回元数据，官方榜单没有，需要逐仓补全（避免打爆 API 限额）
    if (items.some((item) => !item.meta)) {
      const { meta } = await window.api.meta(
        items.slice(0, 30).map((item) => ({ fullName: item.fullName }))
      );
      for (const item of items) {
        const entry = meta[item.fullName];
        if (entry) item.meta = entry;
      }
    }

    state.snapshot = {
      since,
      language,
      page,
      totalCount: payload.totalCount || 0,
      hasMore: Boolean(payload.hasMore),
      // 记录第 1 页榜单，供后续翻页去重（也随缓存保留）
      baseline:
        page === 1
          ? { since, language, names: items.map((item) => item.fullName) }
          : baseline?.since === since && baseline?.language === language
            ? baseline
            : null,
      fetchedAt: Date.now(),
      items
    };
    state.selected = '';
    await window.api.cache.set({ snapshot: state.snapshot });

    // 先结束 loading 再渲染，否则 enrich 里的 renderAll 会画回骨架
    state.loading = false;
    renderAll();
    await enrich(items);
  } catch (err) {
    state.error = err.message || '加载失败';
    // 翻页失败时保留当前页数据，只提示错误，避免把已有列表清空
    if (page > 1 && state.snapshot?.items?.length) {
      renderAll();
      toast(state.error);
    } else {
      renderEmpty(state.error, true);
    }
  } finally {
    state.loading = false;
    els.refresh.classList.remove('spinning');
    renderCacheText();
  }
}

async function enrich(items) {
  if (!state.settings.aiEnabled) return;

  try {
    const result = await window.api.ai.enrich(
      items.map((item) => ({
        fullName: item.fullName,
        name: item.name,
        description: item.description,
        language: item.language,
        topics: item.meta?.topics || []
      }))
    );

    state.categories = { ...state.categories, ...result.categories };
    state.translations = { ...state.translations, ...result.translations };
    renderAll();

    if (result.error) {
      markAiDown(result.error);
      toast(result.error);
      return;
    }

    // 之前失败过、这次成功：重新读一次连接状态，把芯片恢复成正常
    if (state.aiDown) {
      state.aiDown = false;
      await loadAiStatus();
    }
  } catch (err) {
    const message = `AI 连接失败：${err?.message || '未知错误'}`;
    markAiDown(message);
    toast(message);
  }
}

/** 运行期 AI 调用失败：顶部芯片转为未连接并保留原因，避免误以为 AI 生效 */
function markAiDown(detail) {
  state.aiDown = true;
  state.ai = { ...(state.ai || {}), available: false, detail };
  renderAiChip();
}

/* ---------------- 渲染 ---------------- */

function renderAll() {
  renderHeader();
  renderCategories();
  renderIdeaMeta();
  renderList();
  renderPager();
  renderDetail();
  renderCacheText();
}

/** 分页：第 1 页是 GitHub 官方榜单，第 2 页起是搜索接口按星标补充的数据 */
function renderPager() {
  if (!els.pager) return;

  if (isIdeaMode()) {
    els.pager.classList.add('hidden');
    return;
  }

  els.pager.classList.remove('hidden');
  const showButtons = Boolean(state.snapshot);

  els.pagePrev.classList.toggle('hidden', !showButtons);
  els.pageNext.classList.toggle('hidden', !showButtons);
  els.pageJumpWrap.classList.toggle('hidden', !showButtons);

  if (!showButtons) {
    els.pagerHint.textContent = '第 1 页为 GitHub 官方榜单，第 2 页起按总星标补充';
    return;
  }

  const page = state.snapshot.page || 1;
  const hasMore = Boolean(state.snapshot.hasMore);
  els.pagerHint.textContent = !hasMore
    ? '已到底'
    : page > 1
      ? `按总星标补充 · 最多 ${PAGE_LIMIT} 页`
      : '第 2 页起按总星标补充';
  els.pagePrev.disabled = page <= 1;
  els.pageNext.disabled = !hasMore;

  syncPageJump(page);
}

/** 页码输入框跟随当前页；用户正在输入时不覆盖 */
function syncPageJump(current) {
  if (!els.pageJump) return;
  if (document.activeElement === els.pageJump) return;
  els.pageJump.max = String(PAGE_LIMIT);
  els.pageJump.value = String(Math.min(Math.max(current, 1), PAGE_LIMIT));
}

function gotoPage(delta) {
  if (isIdeaMode()) return;
  const page = state.snapshot?.page || 1;
  const next = Math.max(1, page + delta);
  if (next === page) return;
  if (delta > 0 && !state.snapshot?.hasMore) return;
  fetchData({ force: true, page: next });
}

function jumpToPage(value) {
  if (isIdeaMode()) return;
  const target = Math.min(Math.max(Math.floor(Number(value)) || 1, 1), PAGE_LIMIT);
  const page = state.snapshot?.page || 1;
  // 让输入框失焦，渲染时页码才能跟随实际结果回填
  els.pageJump?.blur();
  if (target === page) {
    if (els.pageJump) els.pageJump.value = String(page);
    return;
  }
  fetchData({ force: true, page: target });
}

/** 想法检索面向整个 GitHub，Trending 的时间范围与语言筛选对它不生效，直接藏起来避免误解 */
function renderSidebarMode() {
  const ideaMode = isIdeaMode();
  els.sinceBlock?.classList.toggle('hidden', ideaMode);
  els.languageBlock?.classList.toggle('hidden', ideaMode);
}

function renderHeader() {
  els.backTrending.classList.toggle('hidden', !isIdeaMode());
  renderSidebarMode();

  if (isIdeaMode()) {
    const result = state.idea.result;
    const items = result?.items || [];
    const features = result?.parsed?.features || [];
    const time = result?.meta?.retrieval?.fetchedAt
      ? new Date(result.meta.retrieval.fetchedAt).toLocaleTimeString('zh-CN', {
          hour: '2-digit',
          minute: '2-digit'
        })
      : '';

    els.pageTitle.textContent = state.idea.loading
      ? '正在检索相似项目…'
      : state.idea.error
        ? '检索失败'
        : items.length
          ? `找到 ${items.length} 个相似项目`
          : '没有找到相似项目';
    els.pageSub.textContent = state.idea.loading
      ? 'AI 正在解析想法并检索 GitHub…'
      : state.idea.error
        ? state.idea.error
        : [features.join(' · ') || state.idea.text, time ? `${time} 检索` : '']
            .filter(Boolean)
            .join('  |  ');
    return;
  }

  const since = state.settings?.since || 'daily';
  els.pageTitle.textContent = SINCE_LABEL[since] || '热门仓库';

  const count = currentItems().length;
  const time = state.snapshot
    ? new Date(state.snapshot.fetchedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
    : '';
  const page = state.snapshot?.page || 1;
  const pageText = page > 1 ? ` · 第 ${page} 页 · 按总星标` : '';
  els.pageSub.textContent = count
    ? `${count} 个仓库${pageText}${time ? ` · ${time} 更新` : ''}`
    : '正在加载 GitHub Trending…';
}

function renderCategories() {
  const items = currentItems();

  if (isIdeaMode()) {
    els.catNav.innerHTML = `<button class="cat-item active" data-cat="all">
      <span class="cat-name">全部结果</span><span class="cat-count">${items.length}</span>
    </button>`;
    return;
  }

  const counts = new Map();
  for (const item of items) {
    const id = categoryOf(item);
    counts.set(id, (counts.get(id) || 0) + 1);
  }

  // 选中的分类在新数据里没有条目时回到「全部」，避免列表莫名其妙变空
  if (state.filter.category !== 'all' && !counts.get(state.filter.category)) {
    state.filter.category = 'all';
  }

  const entries = [...counts.entries()]
    .filter(([, n]) => n > 0)
    .sort((a, b) => {
      const orderA = CATEGORY_ORDER.get(a[0]) ?? 99;
      const orderB = CATEGORY_ORDER.get(b[0]) ?? 99;
      return b[1] - a[1] || orderA - orderB;
    });

  const rows = [
    `<button class="cat-item${state.filter.category === 'all' ? ' active' : ''}" data-cat="all">
      <span class="cat-name">全部</span><span class="cat-count">${items.length}</span>
    </button>`
  ];

  for (const [id, count] of entries) {
    const label = CATEGORY_MAP.get(id)?.label || '其他';
    rows.push(
      `<button class="cat-item${state.filter.category === id ? ' active' : ''}" data-cat="${esc(id)}">
        <span class="cat-name">${esc(label)}</span><span class="cat-count">${count}</span>
      </button>`
    );
  }

  // 未命中的分类固定展示并置 0，方便直接确认分类体系的覆盖范围
  const populated = new Set(entries.map(([id]) => id));
  const rest = CATEGORIES.filter((category) => !populated.has(category.id)).sort(
    (a, b) => (CATEGORY_ORDER.get(a.id) ?? 99) - (CATEGORY_ORDER.get(b.id) ?? 99)
  );

  for (const category of rest) {
    rows.push(
      `<button class="cat-item empty" data-cat="${esc(category.id)}" disabled title="当前数据里没有该分类">
        <span class="cat-name">${esc(category.label)}</span><span class="cat-count">0</span>
      </button>`
    );
  }

  els.catNav.innerHTML = rows.join('');
}

function renderList() {
  if (isIdeaMode()) {
    renderIdeaList();
    return;
  }

  const items = visibleItems();
  const list = els.list;

  if (state.loading) {
    renderSkeleton();
    return;
  }

  if (!items.length) {
    renderEmpty(state.error || '没有符合条件的仓库', Boolean(state.error));
    return;
  }

  list.innerHTML = items
    .map((item, index) => {
      const category = CATEGORY_MAP.get(categoryOf(item))?.label || '其他';
      const desc = descriptionOf(item);
      const isNew = isNewRepo(item);
      const color = item.color || 'var(--muted)';
      const selected = state.selected === item.fullName ? ' selected' : '';
      // 「全部」与搜索补充页没有当日增量，改展示总星标
      const totalOnly = isTotalMetric();
      const metric = totalOnly
        ? `<strong>${formatNum(item.totalStars)}</strong><span>${isIdeaMode() ? '星标' : '总星标'}</span>`
        : `<strong>+${formatNum(item.todayStars)}</strong><span>今日</span>`;

      return `<article class="repo${selected}" data-name="${esc(item.fullName)}" tabindex="0">
        <div class="repo-rank">${String(index + 1).padStart(2, '0')}</div>
        <div class="repo-main">
          <div class="repo-head">
            <span class="repo-name">${esc(item.fullName)}</span>
            <span class="tag">${esc(category)}</span>
            ${isNew ? '<span class="tag new">新项目</span>' : ''}
            ${item.meta?.archived ? '<span class="tag archived">已归档</span>' : ''}
          </div>
          <p class="repo-desc">${esc(desc || '暂无描述')}</p>
          <div class="repo-meta">
            ${item.language ? `<span><i class="lang-dot" style="background:${esc(color)}"></i>${esc(item.language)}</span><span class="dot"></span>` : ''}
            <span class="mono">★ ${formatNum(item.totalStars)}</span>
            <span class="mono">⑂ ${formatNum(item.forks)}</span>
            ${item.meta?.createdAt ? `<span>创建于 ${formatRelative(item.meta.createdAt)}</span>` : ''}
          </div>
        </div>
        <div class="repo-today">${metric}</div>
      </article>`;
    })
    .join('');
}

function renderSkeleton() {
  els.list.innerHTML = Array.from({ length: 8 }, () => '<div class="skeleton-row"></div>').join('');
}

function renderEmpty(message, withRetry = false, title = '') {
  els.list.innerHTML = `<div class="empty">
    <strong>${esc(title || (withRetry ? '加载失败' : '这里还没有内容'))}</strong>
    <span>${esc(message)}</span>
    ${withRetry ? '<button class="btn ghost" id="retry-btn">重试</button>' : ''}
  </div>`;

  const retry = $('retry-btn');
  if (retry) retry.addEventListener('click', () => fetchData({ force: true }));
}

/* ---------------- 项目概述（按需 AI） ---------------- */

function summaryPayload(item) {
  return {
    fullName: item.fullName,
    description: item.description || '',
    language: item.language || '',
    totalStars: item.totalStars || 0,
    forks: item.forks || 0,
    topics: item.meta?.topics || []
  };
}

function summaryBodyHtml(item) {
  const entry = state.summaries[item.fullName];

  if (!entry || entry.status === 'idle') {
    // 概述卡片取代了标题下的原始描述，未生成时把原文留在这里兜底
    const origin = item.description
      ? `<p class="summary-origin">${esc(item.description)}</p>`
      : '';
    return `${origin}<p class="summary-hint">点「生成概述」，AI 会读一遍简介（必要时读取 README），说清它做什么、能帮你解决什么问题。</p>`;
  }

  if (entry.status === 'loading') {
    return `<div class="summary-skeleton" aria-hidden="true">
        <span></span><span></span><span></span>
      </div>
      <p class="summary-hint">AI 正在阅读这个项目…</p>`;
  }

  if (entry.status === 'error') {
    return `<p class="summary-error">生成失败：${esc(entry.error)}</p>
      <p class="summary-hint">可以直接点「重试」，或在设置里检查 AI 连接。</p>`;
  }

  const data = entry.data || {};
  const helps = (data.helps || []).map((text) => `<li>${esc(text)}</li>`).join('');
  const meta = [
    data.audience ? `适合：${data.audience}` : '',
    data.readmeUsed ? '依据 README' : '仅依据简介',
    'AI 生成，可能有误'
  ]
    .filter(Boolean)
    .join(' · ');

  return `${data.what ? `<p class="summary-what">${esc(data.what)}</p>` : ''}
    ${data.overview ? `<p class="summary-text">${esc(data.overview)}</p>` : ''}
    ${helps ? `<ul class="summary-helps">${helps}</ul>` : ''}
    ${data.caution ? `<p class="summary-caution">${esc(data.caution)}</p>` : ''}
    <p class="summary-meta">${esc(meta)}</p>`;
}

function summarySectionHtml(item) {
  const entry = state.summaries[item.fullName];
  const loading = entry?.status === 'loading';
  const label = loading
    ? '生成中…'
    : entry?.status === 'done'
      ? '重新生成'
      : entry?.status === 'error'
        ? '重试'
        : '生成概述';

  // 标题即折叠开关：长概述可以在卡片内部滚动，先收起再切换仓库也不丢位置
  return `<div class="detail-section summary" id="summary-box" data-open="${state.summaryOpen ? 'true' : 'false'}">
    <div class="summary-head">
      <button class="summary-toggle" id="summary-toggle" type="button" aria-expanded="${state.summaryOpen}" aria-controls="summary-body">
        <span class="summary-title">项目概述</span>
        <span class="ai-badge">AI</span>
        <svg class="summary-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      <button class="btn ghost summary-btn" id="summary-btn" type="button"${loading ? ' disabled' : ''}>${label}</button>
    </div>
    <div class="summary-body-wrap" id="summary-body-wrap">
      <div class="summary-body" id="summary-body" aria-live="polite">${summaryBodyHtml(item)}</div>
      <span class="summary-fade" aria-hidden="true"></span>
    </div>
  </div>`;
}

/** 只重绘概述区域，避免整块详情重排 */
function paintSummary(item) {
  if (state.selected !== item.fullName) return;
  const body = document.getElementById('summary-body');
  const button = document.getElementById('summary-btn');
  if (!body || !button) return;

  const entry = state.summaries[item.fullName];
  body.innerHTML = summaryBodyHtml(item);
  button.disabled = entry?.status === 'loading';
  button.textContent =
    entry?.status === 'loading'
      ? '生成中…'
      : entry?.status === 'done'
        ? '重新生成'
        : entry?.status === 'error'
          ? '重试'
          : '生成概述';
  syncSummaryScroll();
}

/** 卡片内滚动：内容超高时露出底部渐隐，滚到底后收起 */
function syncSummaryScroll() {
  const wrap = document.getElementById('summary-body-wrap');
  const body = document.getElementById('summary-body');
  if (!wrap || !body || !state.summaryOpen) return;

  const scrollable = body.scrollHeight > body.clientHeight + 1;
  wrap.classList.toggle('scrollable', scrollable);
  wrap.classList.toggle(
    'at-bottom',
    body.scrollTop + body.clientHeight >= body.scrollHeight - 2
  );
}

async function requestSummary(item, force = false) {
  if (state.summaries[item.fullName]?.status === 'loading') return;

  const prev = state.summaries[item.fullName];
  state.summaries[item.fullName] = { status: 'loading', data: prev?.data || null };
  paintSummary(item);

  try {
    const data = await window.api.ai.summary({ repo: summaryPayload(item), force });
    state.summaries[item.fullName] = { status: 'done', data };
  } catch (err) {
    const message = cleanError(err);
    state.summaries[item.fullName] = { status: 'error', error: message, data: prev?.data || null };
    toast(`概述生成失败：${message}`);
  }
  paintSummary(item);
}

function renderDetail() {
  const item = currentItems().find((entry) => entry.fullName === state.selected);

  if (isIdeaMode()) {
    renderIdeaDetail(item);
    return;
  }

  if (!item) {
    els.detail.innerHTML = `<div class="detail-empty">
      <p class="detail-empty-title">选择一个仓库</p>
      <p class="detail-empty-text">左侧列表点击任意项目，这里会显示完整信息和快捷操作。</p>
      <ul class="shortcut-list">
        <li><kbd>↑</kbd><kbd>↓</kbd><span>切换仓库</span></li>
        <li><kbd>Ctrl</kbd><kbd>R</kbd><span>刷新数据</span></li>
        <li><kbd>/</kbd><span>聚焦搜索</span></li>
        <li><kbd>Enter</kbd><span>在浏览器打开</span></li>
      </ul>
    </div>`;
    return;
  }

  const category = CATEGORY_MAP.get(categoryOf(item))?.label || '其他';

  const totalOnly = isTotalMetric();
  const statsHtml = totalOnly
    ? `<div class="stat"><span>总星标</span><strong>${formatNum(item.totalStars)}</strong></div>
       <div class="stat"><span>Fork</span><strong>${formatNum(item.forks)}</strong></div>
       <div class="stat"><span>语言</span><strong>${esc(item.language || '—')}</strong></div>
       <div class="stat"><span>最近推送</span><strong>${esc(formatRelative(item.meta?.pushedAt))}</strong></div>`
    : `<div class="stat accent"><span>今日新增</span><strong>+${formatNum(item.todayStars)}</strong></div>
       <div class="stat"><span>总星标</span><strong>${formatNum(item.totalStars)}</strong></div>
       <div class="stat"><span>Fork</span><strong>${formatNum(item.forks)}</strong></div>
       <div class="stat"><span>语言</span><strong>${esc(item.language || '—')}</strong></div>
       <div class="stat"><span>创建时间</span><strong>${esc(formatRelative(item.meta?.createdAt))}</strong></div>
       <div class="stat"><span>最近推送</span><strong>${esc(formatRelative(item.meta?.pushedAt))}</strong></div>`;

  els.detail.innerHTML = `<div class="detail-head">
      <div>
        <p class="detail-owner">${esc(item.owner)}</p>
        <h2 class="detail-name">${esc(item.name)}</h2>
      </div>
      <span class="tag">${esc(category)}</span>
    </div>

    ${summarySectionHtml(item)}

    <div class="detail-stats">${statsHtml}</div>

    <div class="detail-actions">
      <button class="btn primary" id="open-repo">在浏览器打开</button>
      <button class="btn ghost" id="copy-repo">复制链接</button>
    </div>`;

  $('open-repo').addEventListener('click', () => window.api.openExternal(item.url));
  $('copy-repo').addEventListener('click', async () => {
    await window.api.copy(item.url);
    toast('已复制链接');
  });
  // 首次点击走缓存，已生成过再点则强制重新生成
  $('summary-btn').addEventListener('click', () =>
    requestSummary(item, state.summaries[item.fullName]?.status === 'done')
  );
  $('summary-toggle').addEventListener('click', () => {
    state.summaryOpen = !state.summaryOpen;
    $('summary-box').dataset.open = String(state.summaryOpen);
    $('summary-toggle').setAttribute('aria-expanded', String(state.summaryOpen));
    if (state.summaryOpen) syncSummaryScroll();
  });
  $('summary-body').addEventListener('scroll', syncSummaryScroll);
  syncSummaryScroll();
}

function renderCacheText() {
  if (!state.snapshot) {
    els.cacheText.textContent = '还没有数据';
    return;
  }
  const time = new Date(state.snapshot.fetchedAt).toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit'
  });
  els.cacheText.textContent = `${state.snapshot.items.length} 个仓库 · ${time}`;
}

/* ---------------- 想法结果渲染 ---------------- */

const SCORE_LABEL = { high: '高相关', medium: '中等相关', low: '弱相关', rough: '未精排' };
const REUSE_LABEL = { recommended: '适合复用', possible: '可参考', no: '不建议复用' };
const DIM_LABELS = { fn: '功能匹配', sc: '场景匹配', st: '技术栈', ru: '可复用性' };

function renderIdeaMeta() {
  const wrap = els.ideaMeta;
  const result = state.idea.result;

  if (!isIdeaMode() || !result) {
    wrap.classList.add('hidden');
    wrap.innerHTML = '';
    return;
  }

  wrap.classList.remove('hidden');
  const chips = [];

  const redactInfo = result.meta?.redact;
  if (redactInfo?.count) {
    chips.push(
      `<span class="idea-chip warn">已本地脱敏 ${redactInfo.count} 处${
        redactInfo.labels?.length ? `（${esc(redactInfo.labels.join('、'))}）` : ''
      }</span>`
    );
  }

  const parsed = result.parsed || {};
  if (parsed.domain) chips.push(`<span class="idea-chip">领域 ${esc(parsed.domain)}</span>`);
  if (parsed.language) chips.push(`<span class="idea-chip">技术栈 ${esc(parsed.language)}</span>`);
  for (const feature of (parsed.features || []).slice(0, 5)) {
    chips.push(`<span class="idea-chip soft">${esc(feature)}</span>`);
  }

  const dropped = result.meta?.filters?.dropped || [];
  if (dropped.length) {
    const counts = new Map();
    for (const entry of dropped) {
      const label = entry.label || entry.reason;
      counts.set(label, (counts.get(label) || 0) + 1);
    }
    const summary = [...counts.entries()].map(([label, count]) => `${label} ${count}`).join(' · ');
    chips.push(`<span class="idea-chip soft">已过滤 ${dropped.length} 个：${esc(summary)}</span>`);
  }

  if (result.meta?.retrieval?.source === 'cache') {
    chips.push('<span class="idea-chip">来自缓存</span>');
  }

  const elapsed = result.meta?.elapsedMs;
  if (elapsed) chips.push(`<span class="idea-chip soft">${(elapsed / 1000).toFixed(1)}s</span>`);

  const warnings = (result.warnings || [])
    .map((text) => `<p class="idea-warning">${esc(text)}</p>`)
    .join('');

  wrap.innerHTML = `<div class="idea-chips">${chips.join('')}</div>${warnings}`;
}

function renderIdeaList() {
  if (state.loading) {
    renderSkeleton();
    return;
  }

  const items = visibleItems();
  if (!items.length) {
    renderEmpty(
      state.idea.error || '换个说法，或降低 Star 下限、去掉排除词后重试',
      false,
      '没有找到相关项目'
    );
    return;
  }

  els.list.innerHTML = items
    .map((item, index) => {
      const score = item.score || { total: 0, level: 'rough', modeled: false };
      const reuse = item.reuse?.verdict ? REUSE_LABEL[item.reuse.verdict] : '';
      const matched = (item.matchedFeatures || [])
        .slice(0, 3)
        .map((feature) => `<span class="tag good">${esc(feature)}</span>`)
        .join('');
      const missing = (item.missingFeatures || [])
        .slice(0, 2)
        .map((feature) => `<span class="tag bad">缺 ${esc(feature)}</span>`)
        .join('');
      const selected = state.selected === item.fullName ? ' selected' : '';

      return `<article class="repo${selected}" data-name="${esc(item.fullName)}" tabindex="0">
        <div class="repo-rank">${String(index + 1).padStart(2, '0')}</div>
        <div class="repo-main">
          <div class="repo-head">
            <span class="repo-name">${esc(item.fullName)}</span>
            ${reuse ? `<span class="tag">${esc(reuse)}</span>` : ''}
            ${item.archived ? '<span class="tag archived">已归档</span>' : ''}
          </div>
          <p class="repo-desc">${esc(item.description || '暂无描述')}</p>
          <div class="repo-meta">
            ${
              item.language
                ? `<span><i class="lang-dot" style="background:var(--muted)"></i>${esc(item.language)}</span><span class="dot"></span>`
                : ''
            }
            <span class="mono">★ ${formatNum(item.stats?.stars || 0)}</span>
            <span class="mono">⑂ ${formatNum(item.stats?.forks || 0)}</span>
            <span>${esc(item.license?.spdx || '未声明许可')}</span>
            <span>推送 ${formatRelative(item.stats?.pushedAt)}</span>
          </div>
          ${matched || missing ? `<div class="idea-tags">${matched}${missing}</div>` : ''}
        </div>
        <div class="repo-today idea-score lv-${esc(score.level)}">
          <strong>${score.total}</strong><span>${score.modeled ? '相似度' : '粗排'}</span>
        </div>
      </article>`;
    })
    .join('');
}

function renderIdeaDetail(item) {
  if (!item) {
    els.detail.innerHTML = `<div class="detail-empty">
      <p class="detail-empty-title">选择一个项目</p>
      <p class="detail-empty-text">点击左侧结果，查看相似理由、功能差异与复用建议。</p>
      <ul class="shortcut-list">
        <li><kbd>↑</kbd><kbd>↓</kbd><span>切换项目</span></li>
        <li><kbd>Esc</kbd><span>关闭想法面板</span></li>
        <li><kbd>Enter</kbd><span>在浏览器打开</span></li>
      </ul>
    </div>`;
    return;
  }

  const score = item.score || { total: 0, level: 'rough', modeled: false, dimensions: null };
  const dims = score.dimensions || {};

  const dimRows = Object.entries(DIM_LABELS)
    .map(([key, label]) => {
      const value = dims[key];
      if (typeof value !== 'number') {
        return `<div class="dim"><span class="dim-label">${label}</span><span class="dim-bar empty"></span><span class="dim-value na">无依据</span></div>`;
      }
      return `<div class="dim">
        <span class="dim-label">${label}</span>
        <span class="dim-bar"><i style="width:${Math.round((value / 5) * 100)}%"></i></span>
        <span class="dim-value">${value.toFixed(1)}</span>
      </div>`;
    })
    .join('');

  const reasons = (item.reasons || []).length
    ? item.reasons
        .map(
          (reason) => `<li class="reason${reason.verified ? '' : ' unverified'}">
        <span class="reason-dim">${esc(DIM_LABELS[reason.dimension] || reason.dimension)}</span>
        <span class="reason-text">${esc(reason.text)}</span>
        ${reason.evidence ? `<span class="reason-ev">${esc(reason.evidence)}</span>` : ''}
      </li>`
        )
        .join('')
    : '<li class="reason unverified"><span class="reason-text">未获得 AI 评分，当前按规则粗排</span></li>';

  const tagList = (values, cls) =>
    (values || []).length
      ? values.map((value) => `<span class="tag ${cls}">${esc(value)}</span>`).join('')
      : '<span class="detail-empty-text">—</span>';

  const reuse = item.reuse;

  els.detail.innerHTML = `<div class="detail-head">
      <div>
        <p class="detail-owner">${esc(item.owner)}</p>
        <h2 class="detail-name">${esc(item.name)}</h2>
      </div>
      <span class="tag score-${esc(score.level)}">${score.total} 分 · ${esc(SCORE_LABEL[score.level] || '')}</span>
    </div>

    <p class="detail-desc">${esc(item.description || '暂无描述')}</p>

    <div class="detail-stats">
      <div class="stat"><span>相似度</span><strong>${score.total}</strong></div>
      <div class="stat"><span>星标</span><strong>${formatNum(item.stats?.stars || 0)}</strong></div>
      <div class="stat"><span>Fork</span><strong>${formatNum(item.stats?.forks || 0)}</strong></div>
      <div class="stat"><span>语言</span><strong>${esc(item.language || '—')}</strong></div>
      <div class="stat"><span>许可</span><strong>${esc(item.license?.spdx || '未声明')}</strong></div>
      <div class="stat"><span>最近推送</span><strong>${esc(formatRelative(item.stats?.pushedAt))}</strong></div>
    </div>

    ${
      score.modeled
        ? `<section class="detail-section">
      <p class="detail-section-title">评分维度</p>
      <div class="dim-list">${dimRows}</div>
    </section>`
        : ''
    }

    <section class="detail-section">
      <p class="detail-section-title">相似理由</p>
      <ul class="reason-list">${reasons}</ul>
    </section>

    <section class="detail-section">
      <p class="detail-section-title">功能对照</p>
      <div class="tag-row"><span class="tag-label">匹配</span>${tagList(item.matchedFeatures, 'good')}</div>
      <div class="tag-row"><span class="tag-label">缺失</span>${tagList(item.missingFeatures, 'bad')}</div>
    </section>

    <section class="detail-section">
      <p class="detail-section-title">复用建议</p>
      <p class="detail-desc">${esc(reuse?.note || (reuse ? REUSE_LABEL[reuse.verdict] : '暂无建议'))}</p>
    </section>

    ${
      (item.risks || []).length
        ? `<section class="detail-section">
      <p class="detail-section-title">风险提示</p>
      <ul class="plain-list">${item.risks.map((text) => `<li>${esc(text)}</li>`).join('')}</ul>
    </section>`
        : ''
    }

    ${
      (item.humanCheck || []).length
        ? `<section class="detail-section">
      <p class="detail-section-title">需要人工确认</p>
      <ul class="plain-list">${item.humanCheck.map((text) => `<li>${esc(text)}</li>`).join('')}</ul>
    </section>`
        : ''
    }

    <div class="detail-actions">
      <button class="btn primary" id="open-repo">在浏览器打开</button>
      <button class="btn ghost" id="copy-repo">复制链接</button>
    </div>`;

  $('open-repo').addEventListener('click', () => window.api.openExternal(item.url));
  $('copy-repo').addEventListener('click', async () => {
    await window.api.copy(item.url);
    toast('已复制链接');
  });
}

/* ---------------- 交互 ---------------- */

function setSince(since, persist = true) {
  state.settings.since = since;
  for (const btn of els.sinceGroup.querySelectorAll('button')) {
    btn.classList.toggle('active', btn.dataset.since === since);
  }
  if (persist) {
    window.api.settings.set(state.settings).then(() => fetchData({ force: true, page: 1 }));
  } else {
    renderHeader();
  }
}

/* ---------------- 想法找项目 ---------------- */

function cleanError(err) {
  const raw = String(err?.message || err || '未知错误');
  return raw
    .replace(/^Error invoking remote method '[^']*':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim();
}

function openIdeaPanel() {
  const defaults = state.settings?.idea || {};
  els.ideaPanel.classList.remove('hidden');
  if (state.idea.text) els.ideaInput.value = state.idea.text;
  els.ideaMinStars.value = String(state.idea.filters.minStars ?? defaults.minStars ?? 50);
  els.ideaExclude.value = state.idea.filters.excludeWords ?? defaults.excludeWords ?? '';
  els.ideaInput.focus();
  if (state.idea.text) els.ideaInput.select();
}

function closeIdeaPanel() {
  els.ideaPanel.classList.add('hidden');
  els.ideaHint.classList.remove('warn');
  els.ideaHint.textContent = 'Enter 搜索 · Shift + Enter 换行';
}

async function submitIdea() {
  const text = els.ideaInput.value.trim();
  if (!text) {
    els.ideaHint.classList.add('warn');
    els.ideaHint.textContent = '先用一句话描述你想做的东西';
    els.ideaInput.focus();
    return;
  }

  const minStars = Math.max(0, Number(els.ideaMinStars.value) || 0);
  const excludeWords = els.ideaExclude.value.trim();

  state.idea.text = text;
  state.idea.loading = true;
  state.idea.error = '';
  state.idea.result = null;
  state.idea.filters = { minStars, excludeWords };
  state.mode = 'ideas';
  state.selected = '';
  state.filter.q = '';
  state.filter.category = 'all';
  els.search.value = '';

  els.ideaGo.disabled = true;
  els.ideaGo.textContent = '检索中…';
  els.ideaHint.classList.remove('warn');
  els.ideaHint.textContent = 'AI 正在解析想法并检索 GitHub…';

  renderHeader();
  renderCategories();
  renderIdeaMeta();
  renderSkeleton();
  renderDetail();

  try {
    const result = await window.api.ideas({ text, minStars, excludeWords });
    state.idea.result = result;
    state.idea.loading = false;
    closeIdeaPanel();
    renderAll();
    els.list.scrollTop = 0;

    const first = visibleItems()[0];
    if (first) selectRepo(first.fullName);
    if (result.warnings?.length) toast(result.warnings[0]);
  } catch (err) {
    state.idea.loading = false;
    state.idea.result = null;
    state.idea.error = cleanError(err);
    els.ideaHint.classList.add('warn');
    els.ideaHint.textContent = state.idea.error;
    // 连接类失败同步标到顶部芯片，其余错误只在面板里提示
    if (/连不上|登录|401|403|429|连接|网络|超时/i.test(state.idea.error)) {
      markAiDown(state.idea.error);
    }
    toast(state.idea.error);
    renderAll();
  } finally {
    els.ideaGo.disabled = false;
    els.ideaGo.textContent = '找项目';
  }
}

function backToTrending() {
  state.mode = 'trending';
  state.selected = '';
  state.filter.category = 'all';
  renderAll();
  els.list.scrollTop = 0;
}

function selectRepo(fullName) {
  state.selected = fullName;
  for (const card of els.list.querySelectorAll('.repo')) {
    card.classList.toggle('selected', card.dataset.name === fullName);
  }
  renderDetail();
}

function moveSelection(step) {
  const items = visibleItems();
  if (!items.length) return;
  const index = items.findIndex((item) => item.fullName === state.selected);
  const next = index < 0 ? 0 : Math.min(items.length - 1, Math.max(0, index + step));
  selectRepo(items[next].fullName);
  els.list.querySelector(`.repo[data-name="${CSS.escape(items[next].fullName)}"]`)?.scrollIntoView({ block: 'nearest' });
}

function openSelected() {
  const item = currentItems().find((entry) => entry.fullName === state.selected);
  if (item) window.api.openExternal(item.url);
}

/* ---------------- 设置 ---------------- */

/** 模型条目统一成对象：主进程回退时可能给的是 id 字符串 */
function normalizeModel(entry) {
  const model = typeof entry === 'string' ? { id: entry, name: entry } : entry;
  if (!model || typeof model.id !== 'string' || !model.id) return null;
  return {
    id: model.id,
    name: model.name || model.id,
    credits: model.credits || '',
    badges: Array.isArray(model.badges) ? model.badges : []
  };
}

function normalizeModels(list) {
  return (Array.isArray(list) ? list : []).map(normalizeModel).filter(Boolean);
}

/** 下拉文案：名称 · 消耗倍率 · 徽标（限时免费 / 夜间折扣） */
function modelLabel(model) {
  const extra = [model.credits, ...model.badges.map((badge) => badge.text)].filter(Boolean);
  return extra.length ? `${model.name} · ${extra.join(' · ')}` : model.name;
}

function renderModelOptions(models = normalizeModels(state.models), selected) {
  const list = models.length ? models : normalizeModels(BUILTIN_MODELS);
  const current = selected || els.wbModel.value || state.settings?.workbuddyModel || 'auto';
  const options = list.some((model) => model.id === current)
    ? list
    : [{ id: current, name: current, credits: '', badges: [] }, ...list];

  els.wbModel.innerHTML = options
    .map((model) => `<option value="${esc(model.id)}">${esc(modelLabel(model))}</option>`)
    .join('');
  els.wbModel.value = current;
}

/** 拉取全部可用模型；force=true 跳过主进程 5 分钟缓存 */
async function loadModels(force = false) {
  if (!els.wbRefresh || state.modelsLoading) return;
  state.modelsLoading = true;
  els.wbRefresh.disabled = true;
  els.wbRefresh.classList.add('spinning');

  try {
    const res = await window.api.ai.models({
      force,
      settings: { provider: state.providerDraft, aiEnabled: els.aiEnabled.checked }
    });
    const models = normalizeModels(res?.models);

    if (models.length) {
      state.models = models;
      renderModelOptions(models);
      els.wbHint.textContent = `已连接 ${state.ai.label || 'WorkBuddy'} · ${models.length} 个模型`;
      if (force) toast(`已刷新 ${models.length} 个模型`);
    } else if (force) {
      const message = res?.error || '没有拿到模型列表';
      els.wbHint.textContent = `刷新模型失败：${message}`;
      toast(`刷新失败：${message}`);
    }
  } catch (err) {
    const message = err?.message || '未知错误';
    if (force) {
      els.wbHint.textContent = `刷新模型失败：${message}`;
      toast(`刷新失败：${message}`);
    }
  } finally {
    state.modelsLoading = false;
    els.wbRefresh.disabled = false;
    els.wbRefresh.classList.remove('spinning');
  }
}

function renderProviderList() {
  const provider = state.providerDraft;
  const models = state.models.length
    ? state.models
    : normalizeModels(state.ai?.models?.length ? state.ai.models : BUILTIN_MODELS);

  const catalog = [
    { id: 'workbuddy', name: 'WorkBuddy', letter: 'W', desc: state.ai?.available ? '本机登录态 · 直接可用' : '读取本机登录态' },
    { id: 'manual', name: '手动接口', letter: 'M', desc: 'OpenAI 兼容地址' }
  ];

  els.providerList.innerHTML = catalog
    .map((item) => {
      const selected = provider === item.id;
      return `<div class="provider${selected ? ' selected' : ''}" data-id="${item.id}" role="radio" aria-checked="${selected}" tabindex="0">
        <span class="p-radio" aria-hidden="true"></span>
        <span class="p-icon">${item.letter}</span>
        <span>
          <span class="p-name">${item.name}${selected ? '<em class="p-badge">使用中</em>' : ''}</span>
          <span class="p-desc">${esc(item.desc)}</span>
        </span>
      </div>`;
    })
    .join('');

  els.wbBox.classList.toggle('hidden', provider !== 'workbuddy');
  els.manualBox.classList.toggle('hidden', provider !== 'manual');
  els.wbModelNote.textContent = state.ai?.available ? '来自本机 WorkBuddy' : '登录后可用';
  els.wbHint.textContent = state.ai?.available
    ? `已连接 ${state.ai.label} · ${models.length} 个模型`
    : state.ai?.detail || '读取本机 WorkBuddy 登录态，无需额外进程';

  renderModelOptions(models, state.settings.workbuddyModel || 'auto');

  els.endpoint.value = state.settings.endpoint || '';
  els.model.value = state.settings.model || '';
  els.apiKey.value = state.settings.apiKey || '';
  els.endpointError.textContent = '';
}

/** 用设置面板里的草稿参数做一次真实连通性自检 */
async function testAiConnection() {
  if (!els.aiTest) return;

  const draft = {
    ...state.settings,
    aiEnabled: els.aiEnabled.checked,
    provider: state.providerDraft,
    workbuddyModel: els.wbModel.value || 'auto',
    endpoint: els.endpoint.value.trim(),
    model: els.model.value.trim(),
    apiKey: els.apiKey.value.trim()
  };

  els.aiTest.disabled = true;
  els.aiTest.textContent = '检测中…';
  els.aiTestText.classList.remove('ok', 'warn');
  els.aiTestText.textContent = '正在发送最小请求…';

  try {
    const result = await window.api.ai.test(draft);
    els.aiTestText.classList.add(result.ok ? 'ok' : 'warn');
    els.aiTestText.textContent = result.ok
      ? `连接正常 · ${result.model} · ${result.elapsedMs}ms${result.detail ? ` · ${result.detail}` : ''}`
      : `连接失败：${result.detail || '未知错误'}`;

    if (result.ok) {
      state.aiDown = false;
      await loadAiStatus();
    } else {
      markAiDown(`连接失败：${result.detail || '未知错误'}`);
    }
  } catch (err) {
    const message = `连接失败：${err?.message || '未知错误'}`;
    els.aiTestText.classList.add('warn');
    els.aiTestText.textContent = message;
    markAiDown(message);
  } finally {
    els.aiTest.disabled = false;
    els.aiTest.textContent = '重新检测';
  }
}

/* ---------------- 自动更新 ---------------- */

/** 合并主进程推送的更新状态，并在关键时刻给一次提示 */
function applyUpdateState(patch) {
  if (!patch) return;
  const prev = state.update;
  state.update = { ...prev, ...patch };
  renderUpdate();

  if (prev.status !== patch.status) {
    if (patch.status === 'available') toast(`发现新版本 v${patch.version}`);
    if (patch.status === 'downloaded') toast('更新已下载，重启后安装');
    if (patch.status === 'error') toast(`检查更新失败：${patch.message}`);
  }
}

function renderUpdate() {
  if (!els.updateStatus) return;
  const info = state.update;

  if (els.appVersion) {
    els.appVersion.textContent = info.currentVersion ? `v${info.currentVersion}` : '—';
  }
  els.updateStatus.textContent = info.message || '启动时会自动检查新版本';

  const checking = info.status === 'checking';
  els.updateCheck.disabled = checking || info.status === 'downloading';
  els.updateCheck.textContent = checking ? '检查中…' : '检查更新';

  const downloading = info.status === 'downloading';
  els.updateProgress.classList.toggle('hidden', !downloading);
  els.updateBar.style.width = `${info.percent || 0}%`;

  const action =
    info.status === 'available'
      ? '下载更新'
      : info.status === 'downloaded'
        ? '重启并安装'
        : '';
  els.updateActions.classList.toggle('hidden', !action);
  if (action) els.updateAction.textContent = action;
}

function openSettings() {
  state.providerDraft = state.settings.provider || 'workbuddy';
  els.aiEnabled.checked = state.settings.aiEnabled !== false;
  renderProviderList();
  syncEffortButtons();
  if (els.aiTestText) {
    els.aiTestText.classList.remove('ok', 'warn');
    els.aiTestText.textContent = '发一次最小请求，确认登录态与接口是否可用';
  }
  if (els.aiTest) {
    els.aiTest.disabled = false;
    els.aiTest.textContent = '测试连接';
  }
  els.settings.classList.remove('hidden');
  els.scrim.classList.remove('hidden');

  // 启动时的后台拉取可能还没回来或失败过，打开设置时补一次
  if (!state.models.length) loadModels(false);
}

function closeSettings() {
  els.settings.classList.add('hidden');
  els.scrim.classList.add('hidden');
}

async function saveSettings() {
  const provider = state.providerDraft;
  const endpoint = els.endpoint.value.trim();

  if (provider === 'manual' && !endpoint) {
    els.endpointError.textContent = '手动接口必须填写地址';
    return;
  }
  if (endpoint && !/^https?:\/\/[^\s/]+/i.test(endpoint)) {
    els.endpointError.textContent = '地址需要以 http:// 或 https:// 开头';
    return;
  }
  els.endpointError.textContent = '';

  state.settings = {
    ...state.settings,
    aiEnabled: els.aiEnabled.checked,
    provider,
    workbuddyModel: els.wbModel.value || 'auto',
    endpoint,
    model: els.model.value.trim(),
    apiKey: els.apiKey.value.trim()
  };

  await window.api.settings.set(state.settings);
  await loadAiStatus();
  closeSettings();
  toast('已保存');
  await enrich(currentItems());
}

/* ---------------- 启动 ---------------- */

function bindEvents() {
  els.refresh.addEventListener('click', () => fetchData({ force: true }));
  els.settingsBtn.addEventListener('click', openSettings);

  els.ideaBtn.addEventListener('click', openIdeaPanel);
  els.ideaCancel.addEventListener('click', closeIdeaPanel);
  els.ideaGo.addEventListener('click', submitIdea);
  els.backTrending.addEventListener('click', backToTrending);
  els.pagePrev.addEventListener('click', () => gotoPage(-1));
  els.pageNext.addEventListener('click', () => gotoPage(1));
  els.pageJump.addEventListener('change', () => jumpToPage(els.pageJump.value));
  els.pageJump.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    jumpToPage(els.pageJump.value);
  });

  els.ideaInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submitIdea();
    } else if (event.key === 'Escape') {
      event.stopPropagation();
      closeIdeaPanel();
    }
  });
  els.settingsClose.addEventListener('click', closeSettings);
  els.scrim.addEventListener('click', closeSettings);
  els.settingsSave.addEventListener('click', saveSettings);
  els.aiTest.addEventListener('click', testAiConnection);
  els.wbRefresh.addEventListener('click', () => loadModels(true));

  els.updateCheck.addEventListener('click', async () => {
    applyUpdateState(await window.api.updates.check());
  });
  els.updateAction.addEventListener('click', async () => {
    if (state.update.status === 'available') {
      applyUpdateState(await window.api.updates.download());
    } else if (state.update.status === 'downloaded') {
      await window.api.updates.install();
    }
  });

  els.cacheClear.addEventListener('click', async () => {
    await window.api.cache.clear();
    state.snapshot = null;
    state.categories = {};
    state.translations = {};
    closeSettings();
    toast('缓存已清除');
    await fetchData({ force: true });
  });

  els.sinceGroup.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-since]');
    if (btn) setSince(btn.dataset.since);
  });

  els.language.addEventListener('change', async () => {
    state.settings.language = els.language.value;
    await window.api.settings.set(state.settings);
    await fetchData({ force: true, page: 1 });
  });

  els.sort.addEventListener('change', () => {
    state.filter.sort = els.sort.value;
    renderList();
  });

  els.onlyNew.addEventListener('change', () => {
    state.filter.onlyNew = els.onlyNew.checked;
    renderList();
  });

  let searchTimer = null;
  els.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.filter.q = els.search.value;
      renderList();
    }, 120);
  });

  els.catNav.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-cat]');
    if (!btn) return;
    state.filter.category = btn.dataset.cat;
    renderCategories();
    renderList();
  });

  els.list.addEventListener('click', (event) => {
    const card = event.target.closest('.repo');
    if (card) selectRepo(card.dataset.name);
  });

  els.list.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      const card = event.target.closest('.repo');
      if (card) {
        selectRepo(card.dataset.name);
        openSelected();
      }
    }
  });

  els.themeGroup.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-theme]');
    if (!btn) return;
    state.settings.theme = btn.dataset.theme;
    applyTheme(state.settings.theme);
    await window.api.theme.set(state.settings.theme);
    await window.api.settings.set(state.settings);
  });

  els.effortGroup.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-effort]');
    if (!btn) return;
    state.settings.reasoningEffort = btn.dataset.effort;
    syncEffortButtons();
    await window.api.settings.set(state.settings);
  });

  darkMedia.addEventListener('change', () => {
    if ((state.settings?.theme || 'light') === 'system') applyTheme('system');
  });

  els.providerList.addEventListener('click', (event) => {
    const card = event.target.closest('.provider');
    if (!card) return;
    state.providerDraft = card.dataset.id;
    renderProviderList();
  });

  els.providerList.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('.provider');
    if (!card) return;
    event.preventDefault();
    state.providerDraft = card.dataset.id;
    renderProviderList();
  });

  document.addEventListener('keydown', (event) => {
    const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

    if (event.key === 'Escape') {
      if (!els.ideaPanel.classList.contains('hidden')) closeIdeaPanel();
      else if (!els.settings.classList.contains('hidden')) closeSettings();
      else els.search.blur();
      return;
    }

    if (event.ctrlKey && event.key.toLowerCase() === 'r') {
      event.preventDefault();
      fetchData({ force: true });
      return;
    }

    if (typing) return;

    if (event.key === '/') {
      event.preventDefault();
      els.search.focus();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'j') {
      event.preventDefault();
      moveSelection(1);
      return;
    }
    if (event.key === 'ArrowUp' || event.key === 'k') {
      event.preventDefault();
      moveSelection(-1);
      return;
    }
    if (event.key === 'Enter') {
      openSelected();
    }
  });
}

async function init() {
  cacheEls();
  bindEvents();

  await loadSettings();
  await loadAiStatus();
  // 模型清单走接口，放到后台加载，不阻塞首屏
  loadModels(false);

  if (window.api.updates) {
    window.api.updates.onStatus(applyUpdateState);
    applyUpdateState(await window.api.updates.state());
  }

  const cached = await window.api.cache.get();
  if (cached?.snapshot?.items?.length) {
    state.snapshot = cached.snapshot;
    state.categories = cached.classCache || {};
    state.translations = cached.transCache || {};
    renderAll();
  } else {
    renderSkeleton();
  }

  await fetchData();
}

init();
