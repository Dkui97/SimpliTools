/**
 * GitHub 检索层：搜索 API 并发调用、速率限制读取、README 抓取。
 * 只做网络与字段规范化，不做业务过滤（过滤在 idea-filter.js）。
 */
const cache = require('./idea-cache');

const UA = 'SimpliTools/1.0 (+https://github.com)';
const SEARCH_API = 'https://api.github.com/search/repositories';
const RAW_HOST = 'https://raw.githubusercontent.com';

const SEARCH_TIMEOUT = 8000;
const SEARCH_RETRY_DELAY = 600;
const README_TIMEOUT = 1500;
const README_MAX_CHARS = 4000;
const README_PARALLEL = 6;
const MAX_PARALLEL = 3;
const MAX_CANDIDATES = 80;
const README_NAMES = ['README.md', 'readme.md', 'README.markdown'];

let lastRate = { remaining: null, resetAt: null };

function authHeaders(extra = {}) {
  const headers = {
    'User-Agent': UA,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra
  };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  return headers;
}

function captureRate(res) {
  const remaining = res.headers.get('x-ratelimit-remaining');
  if (remaining !== null && Number.isFinite(Number(remaining))) {
    lastRate.remaining = Number(remaining);
  }
  const reset = res.headers.get('x-ratelimit-reset');
  if (reset !== null && Number(reset) > 0) {
    lastRate.resetAt = new Date(Number(reset) * 1000).toISOString();
  }
}

function snapshotRate() {
  return { remaining: lastRate.remaining, resetAt: lastRate.resetAt };
}

function resetRate() {
  lastRate = { remaining: null, resetAt: null };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 把底层网络异常翻译成用户能看懂的提示 */
function describeFetchError(err) {
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return '请求超时';
  const code = err?.cause?.code || err?.code || '';
  if (code === 'ENOTFOUND') return '域名解析失败，请检查网络';
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'ETIMEDOUT') {
    return '连接 GitHub 失败，请检查网络或代理';
  }
  if (
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'CERT_HAS_EXPIRED' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT'
  ) {
    return 'HTTPS 证书校验失败，可能被代理拦截';
  }
  return err?.message || '网络请求失败';
}

async function mapLimit(list, limit, worker) {
  const out = new Array(list.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (cursor < list.length) {
      const index = cursor++;
      out[index] = await worker(list[index], index);
    }
  });
  await Promise.all(runners);
  return out;
}

/** 常见语言别名 → GitHub 语言名，仅用于把用户原话里的技术栈规范成搜索值 */
const LANGUAGE_CANONICAL = {
  python: 'Python',
  py: 'Python',
  javascript: 'JavaScript',
  js: 'JavaScript',
  node: 'JavaScript',
  nodejs: 'JavaScript',
  'node.js': 'JavaScript',
  typescript: 'TypeScript',
  ts: 'TypeScript',
  java: 'Java',
  go: 'Go',
  golang: 'Go',
  rust: 'Rust',
  cpp: 'C++',
  'c++': 'C++',
  csharp: 'C#',
  'c#': 'C#',
  php: 'PHP',
  ruby: 'Ruby',
  swift: 'Swift',
  kotlin: 'Kotlin',
  dart: 'Dart',
  scala: 'Scala',
  shell: 'Shell',
  bash: 'Shell',
  jupyter: 'Jupyter Notebook',
  vue: 'Vue',
  svelte: 'Svelte',
  html: 'HTML',
  css: 'CSS',
  objc: 'Objective-C',
  'objective-c': 'Objective-C'
};

function matchesAlias(haystack, alias) {
  const needle = String(alias || '').toLowerCase();
  if (!needle) return false;
  // 中文别名直接包含匹配（如 "c语言"）
  if (/[\u4e00-\u9fa5]/.test(needle)) return haystack.includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^a-z0-9+#])${escaped}([^a-z0-9+#]|$)`).test(haystack);
}

/**
 * 只有用户原文里真的提到了技术栈才返回语言名，否则返回空字符串。
 * 目的是堵住 AI 凭领域推测技术栈：没提技术栈的想法不应该被 language: 收窄搜索结果。
 */
function resolveLanguage(text, language) {
  const raw = String(language || '').trim();
  if (!raw) return '';

  const canonical = LANGUAGE_CANONICAL[raw.toLowerCase()] || raw;
  const haystack = String(text || '').toLowerCase();
  const aliases = new Set([raw.toLowerCase(), canonical.toLowerCase()]);

  for (const [alias, name] of Object.entries(LANGUAGE_CANONICAL)) {
    if (name.toLowerCase() === canonical.toLowerCase()) aliases.add(alias);
  }

  for (const alias of aliases) {
    if (matchesAlias(haystack, alias)) return canonical;
  }
  return '';
}

/**
 * 关键词 + 高级筛选器拼成一条 GitHub 搜索语句。
 * 想法检索面向整个 GitHub，不加 pushed: 之类的时间窗筛选，避免把经典老项目排除在外。
 */
function composeQuery(keyword, filters = {}) {
  const parts = [String(keyword || '').trim()];
  const minStars = Number(filters.minStars);
  if (Number.isFinite(minStars) && minStars > 0) parts.push(`stars:>=${Math.floor(minStars)}`);
  if (filters.language) parts.push(`language:${String(filters.language).trim()}`);
  if (filters.license) parts.push(`license:${String(filters.license).trim()}`);
  return parts.filter(Boolean).join(' ');
}

function mapRepo(item, recall) {
  const license = item.license?.spdx_id && item.license.spdx_id !== 'NOASSERTION'
    ? { spdx: item.license.spdx_id, name: item.license.name || '' }
    : { spdx: '', name: item.license?.name || '' };

  return {
    fullName: item.full_name,
    owner: item.owner?.login || String(item.full_name || '').split('/')[0],
    name: item.name || '',
    url: item.html_url || `https://github.com/${item.full_name}`,
    description: (item.description || '').trim(),
    language: item.language || '',
    topics: Array.isArray(item.topics) ? item.topics.filter(Boolean) : [],
    license,
    archived: !!item.archived,
    disabled: !!item.disabled,
    stats: {
      stars: item.stargazers_count || 0,
      forks: item.forks_count || 0,
      issues: item.open_issues_count || 0,
      createdAt: item.created_at || null,
      pushedAt: item.pushed_at || null
    },
    recall: recall || null,
    readme: { text: '', truncated: false, ok: false },
    rough: null,
    score: null,
    reasons: [],
    matchedFeatures: [],
    missingFeatures: [],
    reuse: null,
    risks: [],
    humanCheck: []
  };
}

async function runQuery(keyword, perPage, filters) {
  const q = composeQuery(keyword, filters);
  const url = `${SEARCH_API}?q=${encodeURIComponent(q)}&sort=stars&order=desc&per_page=${perPage}`;

  try {
    let res = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(SEARCH_TIMEOUT) });
    captureRate(res);

    // 403/429 且明确还有余量时退避重试一次；余量为 0 就没必要再打
    if ((res.status === 403 || res.status === 429) && lastRate.remaining !== 0) {
      await sleep(SEARCH_RETRY_DELAY);
      res = await fetch(url, { headers: authHeaders(), signal: AbortSignal.timeout(SEARCH_TIMEOUT) });
      captureRate(res);
    }

    if (!res.ok) {
      const limited = res.status === 403 || res.status === 429;
      return {
        q,
        ok: false,
        hits: 0,
        error: limited ? 'GitHub 搜索限流' : `GitHub 搜索返回 HTTP ${res.status}`
      };
    }

    const data = await res.json();
    const raw = Array.isArray(data.items) ? data.items : [];
    return { q, ok: true, hits: raw.length, items: raw, error: '' };
  } catch (err) {
    return { q, ok: false, hits: 0, error: describeFetchError(err) };
  }
}

/**
 * 多路并行搜索，按 full_name 去重。
 * @returns {{items: object[], queries: object[], rateLimit: object}}
 */
async function searchAll(queries, options = {}) {
  const perPage = Number(options.perPage) || 30;
  const filters = options.filters || {};
  const unique = [...new Set((queries || []).map((q) => String(q || '').trim()).filter(Boolean))].slice(
    0,
    MAX_PARALLEL
  );

  if (!unique.length) return { items: [], queries: [], rateLimit: snapshotRate() };

  // 余量吃紧时主动降到一路，把额度留给用户的下一次查询
  const effective = lastRate.remaining !== null && lastRate.remaining <= 2 ? unique.slice(0, 1) : unique;
  const settled = await Promise.all(effective.map((q) => runQuery(q, perPage, filters)));

  const seen = new Map();
  const reports = [];

  for (const entry of settled) {
    if (!entry.ok) {
      reports.push({ q: entry.q, ok: false, hits: 0, error: entry.error });
      continue;
    }
    for (const [index, raw] of entry.items.entries()) {
      if (!raw?.full_name || seen.has(raw.full_name)) continue;
      seen.set(raw.full_name, mapRepo(raw, { q: entry.q, rank: index + 1 }));
    }
    reports.push({ q: entry.q, ok: true, hits: entry.hits, error: '' });
  }

  const items = [...seen.values()]
    .sort((a, b) => b.stats.stars - a.stats.stars)
    .slice(0, MAX_CANDIDATES);

  return { items, queries: reports, rateLimit: snapshotRate() };
}

function cleanReadme(markdown) {
  return String(markdown)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/<[^>]{1,200}>/g, ' ')
    .replace(/\[([^\]]{1,120})\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_~`|>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchReadme(fullName, options = {}) {
  const maxChars = Number(options.maxChars) || README_MAX_CHARS;
  const timeoutMs = Number(options.timeoutMs) || README_TIMEOUT;

  for (const name of README_NAMES) {
    try {
      const res = await fetch(`${RAW_HOST}/${fullName}/HEAD/${name}`, {
        headers: { 'User-Agent': UA },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) continue;
      const raw = await res.text();
      if (!raw.trim()) continue;
      const cleaned = cleanReadme(raw);
      if (!cleaned) continue;
      return {
        text: cleaned.slice(0, maxChars),
        truncated: cleaned.length > maxChars,
        ok: true
      };
    } catch {
      /* 换下一个 README 文件名 */
    }
  }

  return { text: '', truncated: false, ok: false };
}

/** 并发补齐 README，命中缓存直接复用；失败保持 ok=false，由上层降级 */
async function enrichReadmes(items, options = {}) {
  const parallel = Number(options.parallel) || README_PARALLEL;
  const timeoutMs = Number(options.timeoutMs) || README_TIMEOUT;

  await mapLimit(items, parallel, async (item) => {
    const key = `readme:${item.fullName}`;
    const cached = cache.get(key);
    if (cached) {
      item.readme = cached;
      return;
    }
    const readme = await fetchReadme(item.fullName, { timeoutMs });
    item.readme = readme;
    if (readme.ok) cache.set(key, readme, cache.TTL.readme);
  });

  return items;
}

module.exports = {
  searchAll,
  fetchReadme,
  enrichReadmes,
  composeQuery,
  resolveLanguage,
  rateLimit: snapshotRate,
  resetRate,
  cleanReadme,
  mapRepo,
  MAX_PARALLEL
};
