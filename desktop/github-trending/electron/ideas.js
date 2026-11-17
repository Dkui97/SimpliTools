/**
 * 想法 → 相似 GitHub 项目
 *
 * 流水线：脱敏 → 缓存 → AI 出词 → 多路搜索 → 硬过滤 → 规则粗排
 *        → README 富化 → LLM 相关性重排 → 加权总分 → 组装结果
 *
 * 约束：
 * - AI 是唯一出词入口，调用失败直接报错，不回落到本地拼词；
 * - 只基于 GitHub 元数据与 README 判断，重排理由必须能在原文中找到依据；
 * - 降级只针对 GitHub 限流/README/精排超时，且必须在 warnings 中明示。
 */
const ai = require('./ai');
const github = require('./idea-github');
const filters = require('./idea-filter');
const cache = require('./idea-cache');
const { redact } = require('./idea-redact');

const TOP_N = 20;
const QUERY_LIMIT = 3;
const RERANK_TIMEOUT = 4500;
const README_TIMEOUT = 1500;

const MODEL_WEIGHTS = { fn: 35, sc: 20, st: 15, ru: 15 };
const RULE_WEIGHTS = { activity: 10, trust: 5 };

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 5 分制维度 × 权重 → 百分制；未精排用粗排分折算 */
function composeScore(item, model) {
  if (!model) {
    const rough = Number(item?.rough?.score) || 0;
    return { total: Math.round(rough * 70), level: 'rough', modeled: false, dimensions: null };
  }

  const parts = [];
  for (const key of Object.keys(MODEL_WEIGHTS)) {
    const value = model.dimensions?.[key];
    if (typeof value === 'number') parts.push({ score: value, weight: MODEL_WEIGHTS[key] });
  }
  parts.push({ score: filters.activityScore(item.stats?.pushedAt), weight: RULE_WEIGHTS.activity });
  parts.push({ score: filters.trustScore(item), weight: RULE_WEIGHTS.trust });

  const weight = parts.reduce((sum, part) => sum + part.weight, 0);
  const weighted = parts.reduce((sum, part) => sum + part.score * part.weight, 0);
  const total = weight ? Math.round((weighted / weight) * 20) : 0;

  return {
    total,
    level: total >= 75 ? 'high' : total >= 55 ? 'medium' : 'low',
    modeled: true,
    dimensions: model.dimensions
  };
}

function buildItem(item, model) {
  return {
    ...item,
    score: composeScore(item, model),
    reasons: model?.reasons || [],
    matchedFeatures: model?.matched?.length ? model.matched : (item.rough?.hitFeatures || []).slice(0, 3),
    missingFeatures: model?.missing || [],
    reuse: model?.reuse || null,
    risks: model?.risks || [],
    humanCheck: model?.check || []
  };
}

function emptyPayload(context) {
  const { queries, warnings, secret, found, started, dropped, minStars } = context;
  warnings.push('没有符合条件的项目，可尝试降低 Star 下限、去掉排除词或换个说法');

  return {
    ok: true,
    items: [],
    parsed: {
      domain: context.parsed?.domain || '',
      features: context.parsed?.features || [],
      en: context.parsed?.en || [],
      topics: context.parsed?.topics || [],
      language: context.language || ''
    },
    queries,
    notice: '',
    warnings,
    meta: {
      redact: { count: secret.count, labels: secret.labels },
      retrieval: {
        fetchedAt: new Date().toISOString(),
        source: 'live',
        queries: found?.queries || [],
        rateLimit: found?.rateLimit || { remaining: null, resetAt: null }
      },
      filters: { applied: ['archived', `stars>=${minStars}`], dropped: dropped || [] },
      elapsedMs: Date.now() - started
    }
  };
}

function fromCache(cached, secret, started) {
  const data = JSON.parse(JSON.stringify(cached));
  data.meta.retrieval.source = 'cache';
  data.meta.redact = { count: secret.count, labels: secret.labels };
  data.meta.elapsedMs = Date.now() - started;
  data.notice = '结果来自 30 分钟内的缓存';
  return data;
}

/**
 * @param {string|{text:string, minStars?:number, excludeWords?:string}} input
 * @param {object} settings
 */
async function search(input, settings = {}) {
  const started = Date.now();
  const request = typeof input === 'string' ? { text: input } : input || {};
  const rawText = String(request.text || '').trim().slice(0, 600);
  if (!rawText) throw new Error('先用一句话描述你想做的产品');

  const ideaSettings = settings.idea || {};
  const minStars = Number(request.minStars ?? ideaSettings.minStars ?? 50) || 0;
  const excludeWords = String(request.excludeWords ?? ideaSettings.excludeWords ?? '').trim();

  const secret = redact(rawText);
  const cacheKey = cache.buildKey(['idea', secret.text, minStars, excludeWords]);
  const cached = cache.get(cacheKey);
  if (cached) return fromCache(cached, secret, started);

  // A 方案：AI 不可用直接抛错，由渲染层明确告知用户
  const parsed = await ai.generateQueries(secret.text, settings);

  const queries = parsed.queries.slice(0, QUERY_LIMIT);
  // 技术栈只在用户原话提到时才拼进查询，AI 推测出来的直接丢弃
  const language = github.resolveLanguage(secret.text, parsed.language);
  const searchFilters = { minStars, language };
  if (ideaSettings.license && ideaSettings.licensePolicy === 'allow') {
    searchFilters.license = ideaSettings.license;
  }

  const found = await github.searchAll(queries, { perPage: 30, filters: searchFilters });

  const warnings = [];
  for (const entry of found.queries) {
    if (!entry.ok) warnings.push(`搜索「${entry.q}」失败：${entry.error}`);
  }

  // 全部查询都失败说明是网络/限流问题，不能伪装成"没有找到"
  if (found.queries.length && found.queries.every((entry) => !entry.ok)) {
    throw new Error(found.queries[0].error || 'GitHub 搜索失败，请稍后重试');
  }
  if (found.rateLimit.remaining !== null && found.rateLimit.remaining <= 2) {
    warnings.push(`GitHub 搜索额度仅剩 ${found.rateLimit.remaining} 次，可稍后再试以避免限流`);
  }

  const { kept, dropped } = filters.hardFilter(found.items, { minStars, excludeWords });
  const ranked = filters.roughRank(kept, [...parsed.en, ...parsed.features]);
  const shortlist = ranked.slice(0, TOP_N);

  const context = { queries, warnings, secret, found, started, dropped, minStars, parsed, language };
  if (!shortlist.length) return emptyPayload(context);

  await github.enrichReadmes(shortlist, { timeoutMs: README_TIMEOUT, parallel: 6 });
  const readmeFailed = shortlist.filter((item) => !item.readme?.ok).length;
  if (readmeFailed) warnings.push(`${readmeFailed} 个仓库 README 未取到，仅按描述评估可复用性`);

  const modelByRepo = new Map();
  try {
    const reranked = await withTimeout(
      ai.rerank(secret.text, shortlist, settings),
      RERANK_TIMEOUT,
      'AI 评估超时'
    );
    for (const row of reranked.results) modelByRepo.set(row.fullName, row);
    if (reranked.unverified) warnings.push(`已剔除 ${reranked.unverified} 个缺少原文依据的评分项`);
  } catch (err) {
    warnings.push(`AI 精排未完成（${err.message}），当前排序为规则粗排`);
  }

  const items = shortlist
    .map((item) => buildItem(item, modelByRepo.get(item.fullName) || null))
    // 结果按收藏人数（Star）倒序，同分时用相似度兜底
    .sort(
      (a, b) =>
        (b.stats?.stars || 0) - (a.stats?.stars || 0) || b.score.total - a.score.total
    );

  const payload = {
    ok: true,
    items,
    parsed: {
      domain: parsed.domain,
      features: parsed.features,
      en: parsed.en,
      topics: parsed.topics,
      language
    },
    queries,
    notice: '',
    warnings,
    meta: {
      redact: { count: secret.count, labels: secret.labels },
      retrieval: {
        fetchedAt: new Date().toISOString(),
        source: 'live',
        queries: found.queries,
        rateLimit: found.rateLimit
      },
      filters: {
        applied: ['archived', `stars>=${minStars}`],
        dropped
      },
      elapsedMs: Date.now() - started
    }
  };

  cache.set(cacheKey, payload, cache.TTL.result);
  return payload;
}

module.exports = { search, TOP_N };
