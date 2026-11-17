const BATCH_LIMIT = 25;
const DESC_LIMIT = 110;
const TIMEOUT_MS = 90000;

let taxonomyModule = null;
let authModule = null;

async function loadTaxonomy() {
  if (!taxonomyModule) taxonomyModule = await import('./taxonomy.mjs');
  return taxonomyModule;
}

async function loadAuth() {
  if (!authModule) {
    try {
      authModule = await import('./workbuddy-auth.mjs');
    } catch {
      authModule = null;
    }
  }
  return authModule;
}

function buildSystem(translate) {
  const lines = taxonomyModule.CATEGORIES.map((c) => `- ${c.id}: ${c.label}`).join('\n');
  const base = [
    '你是开源仓库分类器，并把仓库描述翻译成简体中文。',
    '可选分类：',
    lines,
    '要求：',
    '1. category 只能取上面的 id，无法判断时用 other；',
    '2. desc_zh 是简洁中文简述，不超过 40 个汉字，专有名词保留原文，不要加引号；',
    '3. 描述为空或看不懂时 desc_zh 返回空字符串。',
    '只输出 JSON，不要任何解释、不要 markdown 代码块。',
    '输出格式：{"results":[{"repo":"owner/name","category":"ai-app","desc_zh":"中文简述"}]}'
  ];
  return translate ? base.join('\n') : base.slice(0, 2).concat(lines).join('\n');
}

function buildPayload(items) {
  return JSON.stringify(
    items.map((item) => ({
      repo: item.fullName,
      desc: (item.description || '').slice(0, DESC_LIMIT),
      lang: item.language || ''
    }))
  );
}

function extract(text) {
  const empty = { categories: {}, translations: {} };
  if (!text) return empty;

  const cleaned = String(text).replace(/```json/gi, '```').replace(/```/g, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return empty;

  let parsed;
  try {
    parsed = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return empty;
  }

  const list = Array.isArray(parsed) ? parsed : parsed.results;
  if (!Array.isArray(list)) return empty;

  const out = { categories: {}, translations: {} };
  for (const row of list) {
    if (!row || typeof row.repo !== 'string') continue;
    const key = row.repo.toLowerCase();
    if (taxonomyModule.CATEGORY_MAP.has(row.category) && row.category !== 'other') {
      out.categories[key] = row.category;
    }
    if (typeof row.desc_zh === 'string') {
      const zh = row.desc_zh.trim().replace(/^["'「《]|["'」》]$/g, '');
      if (zh) out.translations[key] = zh;
    }
  }
  return out;
}

async function callWorkbuddy(messages, settings, effort) {
  const mod = await loadAuth();
  if (!mod) throw new Error('缺少 WorkBuddy 凭据模块');
  const model = mod.MODELS.includes(settings.workbuddyModel) ? settings.workbuddyModel : 'auto';
  const params = { model, messages };
  if (effort) params.reasoning_effort = effort;
  const completion = await mod.createChatCompletion(params);
  return completion?.choices?.[0]?.message?.content || '';
}

async function callManual(messages, settings, effort) {
  const base = String(settings.endpoint || '').replace(/\/+$/, '');
  if (!base) throw new Error('未填写接口地址');

  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {})
    },
    body: JSON.stringify({
      model: settings.model || 'auto',
      temperature: 0,
      ...(effort ? { reasoning_effort: effort } : {}),
      messages
    }),
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  if (!res.ok) throw new Error(`接口返回 HTTP ${res.status}`);
  const data = await res.json();
  return data?.choices?.[0]?.message?.content || '';
}

const EFFORTS = new Set(['low', 'medium', 'high']);

function normalizeEffort(value) {
  const effort = String(value || '').toLowerCase();
  return EFFORTS.has(effort) ? effort : 'medium';
}

/**
 * 统一对话入口：附带推理强度。
 * 上游若不认识 reasoning_effort（返回 4xx），自动去掉该参数重试一次，避免老网关直接不可用。
 */
async function chat(messages, settings) {
  const effort = normalizeEffort(settings.reasoningEffort);
  const run = (useEffort) =>
    settings.provider === 'manual'
      ? callManual(messages, settings, useEffort ? effort : '')
      : callWorkbuddy(messages, settings, useEffort ? effort : '');

  try {
    return await run(true);
  } catch (err) {
    if (!/4\d\d/.test(String(err?.message || ''))) throw err;
    return run(false);
  }
}

async function status(settings) {
  const tax = await loadTaxonomy();

  if (!settings.aiEnabled) {
    return { available: false, label: 'AI 已关闭', detail: '仅使用本地规则分类', models: [] };
  }

  if (settings.provider === 'manual') {
    const endpoint = String(settings.endpoint || '').trim();
    return {
      available: Boolean(endpoint),
      label: endpoint ? '手动接口' : '未填写接口地址',
      detail: endpoint,
      models: []
    };
  }

  const mod = await loadAuth();
  if (!mod) return { available: false, label: '缺少凭据模块', detail: 'WorkBuddy 登录态不可用', models: [] };

  const st = mod.getStatus();
  if (!st.loggedIn) {
    return {
      available: false,
      label: 'WorkBuddy 未登录',
      detail: st.error || '请先登录桌面端',
      models: mod.MODELS
    };
  }

  return {
    available: true,
    label: `WorkBuddy · ${st.nickname || '本机账号'}`,
    detail: st.domain || '',
    models: mod.MODELS,
    selected: mod.MODELS.includes(settings.workbuddyModel) ? settings.workbuddyModel : 'auto',
    note: tax.CATEGORIES.length ? '' : ''
  };
}

async function enrich(items, settings, caches) {
  await loadTaxonomy();

  const classCache = { ...(caches.classCache || {}) };
  const transCache = { ...(caches.transCache || {}) };
  const categories = {};
  const translations = {};
  const targets = [];
  const HAN = /\p{Script=Han}/u;

  for (const item of items) {
    const key = item.fullName;
    let category = classCache[key];

    if (!category) {
      const local = taxonomyModule.localClassify({
        name: item.name,
        description: item.description,
        topics: item.topics || []
      });
      if (local) {
        category = local.category;
        classCache[key] = category;
      }
    }

    categories[key] = category || 'other';
    if (transCache[key]) translations[key] = transCache[key];

    const needCategory = !category;
    const needTranslation = Boolean(item.description) && !transCache[key] && !HAN.test(item.description);
    if (needCategory || needTranslation) targets.push(item);
  }

  if (!settings.aiEnabled) {
    return { categories, translations, classCache, transCache, error: null };
  }
  if (!targets.length) {
    return { categories, translations, classCache, transCache, error: null };
  }

  const batch = targets.slice(0, BATCH_LIMIT);
  const messages = [
    { role: 'system', content: buildSystem(true) },
    { role: 'user', content: buildPayload(batch) }
  ];

  try {
    const text = await chat(messages, settings);

    const parsed = extract(text);
    for (const [key, value] of Object.entries(parsed.categories)) {
      classCache[key] = value;
      categories[key] = value;
    }
    for (const [key, value] of Object.entries(parsed.translations)) {
      transCache[key] = value;
      translations[key] = value;
    }
    return { categories, translations, classCache, transCache, error: null };
  } catch (err) {
    return {
      categories,
      translations,
      classCache,
      transCache,
      error: `AI 处理失败：${err.message}`
    };
  }
}

/** 从可能夹带 markdown 的回复里抠出第一个 JSON 对象 */
function extractJson(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
}

function normalizeList(value, limit, maxLength) {
  const list = Array.isArray(value) ? value : [];
  const cleaned = list
    .map((item) => String(item || '').replace(/^["'`]|["'`]$/g, '').trim())
    .filter(Boolean)
    .map((item) => item.slice(0, maxLength));
  return [...new Set(cleaned)].slice(0, limit);
}

/**
 * 把一句想法转成 GitHub 检索条件。
 * A 方案：AI 是唯一出词入口，调用失败直接抛错，不回落到本地拼词。
 */
async function generateQueries(idea, settings) {
  const text = String(idea || '').trim().slice(0, 600);
  if (!text) throw new Error('请先描述你的想法');
  if (!settings.aiEnabled) throw new Error('AI 已关闭，无法理解想法');
  if (settings.provider === 'manual' && !String(settings.endpoint || '').trim()) {
    throw new Error('未配置 AI 接口地址，无法理解想法');
  }

  const messages = [
    {
      role: 'system',
      content: [
        '你是 GitHub 项目检索助手，负责把用户的产品想法转成检索条件。',
        '只输出一个 JSON 对象，不要解释、不要 markdown 代码块：',
        '{"domain":"领域","features":["用户想实现的核心功能"],"en":["english keyword"],"queries":["github 搜索语句"],"topics":["github topic"],"language":""}',
        '要求：',
        '1. features 2-5 条，保持用户原意，用中文短语；',
        '2. en 3-6 个英文技术关键词，用于召回与匹配打分；',
        '3. queries 2-4 条英文搜索语句，每条 2-5 个词，可用 in:name,description 限定；',
        '   不要写 stars:/pushed:/license: 等筛选器，不要写日期，不要用 OR；',
        '4. topics 2-4 个 GitHub topic（小写、连字符）；',
        '5. language 只能填用户原话中真实出现的编程语言名（如 Python、Go、TypeScript），必须是用户自己写出来的；',
        '   没有提到技术栈就留空字符串，禁止根据领域或常见做法推测；'
      ].join('\n')
    },
    { role: 'user', content: text }
  ];

  const reply = await chat(messages, settings);

  const data = extractJson(reply);
  if (!data) throw new Error('AI 没有返回可解析的检索条件，请重试或换个说法');

  const queries = normalizeList(data.queries, 4, 80);
  if (!queries.length) throw new Error('AI 没有给出可用的搜索词');

  return {
    domain: String(data.domain || '').trim().slice(0, 40),
    features: normalizeList(data.features, 5, 40),
    en: normalizeList(data.en, 8, 40),
    queries,
    topics: normalizeList(data.topics, 4, 40),
    language: String(data.language || '').trim().slice(0, 30)
  };
}

const RERANK_DIMS = ['fn', 'sc', 'st', 'ru'];
const REUSE_VERDICTS = new Set(['recommended', 'possible', 'no']);

function clampScore(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return null;
  return Number(Math.max(0, Math.min(5, num)).toFixed(1));
}

function normalizeForMatch(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** evidence 必须是候选原文的连续片段，否则视为编造 */
function verifyEvidence(evidence, candidate) {
  const needle = normalizeForMatch(evidence);
  if (!needle || needle.length < 4) return false;
  const haystack = normalizeForMatch(
    [candidate.description || '', (candidate.topics || []).join(' '), candidate.readme?.text || ''].join(' ')
  );
  return haystack.includes(needle);
}

/**
 * LLM 相关性重排：只打 4 个语义维度，活跃度/可信度由代码计算。
 * @returns {{results: object[], unverified: number}}
 */
async function rerank(idea, candidates, settings) {
  if (!Array.isArray(candidates) || !candidates.length) return { results: [], unverified: 0 };
  if (!settings.aiEnabled) throw new Error('AI 已关闭，无法评估相关性');

  const payload = candidates.map((item, index) => ({
    id: index + 1,
    repo: item.fullName,
    desc: (item.description || '').slice(0, 160),
    topics: (item.topics || []).slice(0, 8),
    readme: (item.readme?.text || '').slice(0, 400)
  }));

  const messages = [
    {
      role: 'system',
      content: [
        '你是开源项目选型顾问。根据用户想法评估候选仓库的相似度，只输出 JSON：',
        '{"results":[{"id":1,"fn":4,"sc":3,"st":3,"ru":4,"matched":["功能"],"missing":["功能"],"reasons":[{"d":"fn","text":"理由","ev":"原文片段"}],"reuse":"recommended","reuseNote":"说明","risks":["风险"],"check":["需人工确认"}]}',
        '规则：',
        '- 只能依据给出的 desc/topics/readme 判断，不得使用外部知识，不得编造仓库；',
        '- fn 功能匹配、sc 场景领域、st 技术栈可复用、ru 可复用性，均 0-5 分，保留一位小数；',
        '- ev 必须是该仓库 desc/topics/readme 中的连续原文片段（不超过 40 字符），不得改写；',
        '  没有依据时该维度给 0 分且不写 ev；',
        '- matched/missing 只能来自用户想法中的功能点，各最多 3 条；',
        '- reasons 最多 3 条；reuse 取 recommended/possible/no；',
        '- risks、check 各最多 2 条，每条不超过 20 字。'
      ].join('\n')
    },
    {
      role: 'user',
      content: `用户想法：${String(idea || '').slice(0, 600)}\n\n候选仓库：\n${JSON.stringify(payload)}`
    }
  ];

  const reply = await chat(messages, settings);

  const data = extractJson(reply);
  if (!data) throw new Error('AI 没有返回可解析的评估结果');

  const rows = Array.isArray(data.results) ? data.results : [];
  const seen = new Set();
  const results = [];
  let unverified = 0;

  for (const row of rows) {
    const index = Number(row?.id);
    if (!Number.isInteger(index) || index < 1 || index > candidates.length || seen.has(index)) continue;
    seen.add(index);

    const candidate = candidates[index - 1];
    const dims = {};
    for (const key of RERANK_DIMS) dims[key] = clampScore(row[key]);

    const reasons = [];
    for (const reason of (Array.isArray(row.reasons) ? row.reasons : []).slice(0, 3)) {
      const text = String(reason?.text || '').trim().slice(0, 40);
      if (!text) continue;
      const dimension = RERANK_DIMS.includes(String(reason?.d)) ? String(reason.d) : 'fn';
      const evidence = String(reason?.ev || '').trim().slice(0, 60);
      const verified = evidence ? verifyEvidence(evidence, candidate) : false;
      reasons.push({ dimension, text, evidence, verified });
    }

    // 有分但没有任何可核验证据的维度，按编造处理，剔除该维度
    const verifiedDims = new Set(reasons.filter((item) => item.verified).map((item) => item.dimension));
    for (const key of RERANK_DIMS) {
      if (dims[key] === null) continue;
      if (dims[key] > 0 && !verifiedDims.has(key)) {
        dims[key] = null;
        unverified += 1;
      }
    }

    const verdict = String(row.reuse || '').trim();
    results.push({
      fullName: candidate.fullName,
      dimensions: dims,
      reasons,
      matched: normalizeList(row.matched, 3, 30),
      missing: normalizeList(row.missing, 3, 30),
      reuse: {
        verdict: REUSE_VERDICTS.has(verdict) ? verdict : 'possible',
        note: String(row.reuseNote || '').trim().slice(0, 60)
      },
      risks: normalizeList(row.risks, 2, 40),
      check: normalizeList(row.check, 2, 40),
      unverified
    });
  }

  return { results, unverified };
}

/**
 * 连接自检：真实发一次最小请求，确认登录态 / 接口地址确实可用。
 * 不跟随推理强度，避免网关不认识 reasoning_effort 时误判为连接失败。
 */
async function test(settings = {}) {
  const provider = settings.provider === 'manual' ? 'manual' : 'workbuddy';
  const model =
    provider === 'manual'
      ? String(settings.model || '').trim() || 'auto'
      : String(settings.workbuddyModel || '').trim() || 'auto';
  const started = Date.now();

  if (!settings.aiEnabled) {
    return { ok: false, provider, model, elapsedMs: 0, detail: 'AI 增强已关闭，打开后才能联网自检' };
  }

  if (provider === 'manual' && !String(settings.endpoint || '').trim()) {
    return { ok: false, provider, model, elapsedMs: 0, detail: '未填写接口地址（OpenAI 兼容，必填）' };
  }

  const messages = [
    { role: 'system', content: '你只需要回复 OK 两个字母，不要输出其他内容。' },
    { role: 'user', content: 'ping' }
  ];

  try {
    const reply =
      provider === 'manual'
        ? await callManual(messages, settings, '')
        : await callWorkbuddy(messages, settings, '');
    const preview = String(reply || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return {
      ok: true,
      provider,
      model,
      elapsedMs: Date.now() - started,
      detail: preview ? `返回「${preview}」` : '接口可达，但返回内容为空'
    };
  } catch (err) {
    return {
      ok: false,
      provider,
      model,
      elapsedMs: Date.now() - started,
      detail: err?.message || '未知错误'
    };
  }
}

module.exports = { status, test, enrich, generateQueries, rerank, extractJson };
