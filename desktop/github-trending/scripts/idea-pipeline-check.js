/**
 * 想法检索编排层测试：mock 掉 AI 与 GitHub 网络，只验证流水线行为。
 * 覆盖：脱敏、硬过滤、精排降级、缓存命中、AI 关闭报错、空结果提示。
 * 运行：npm run check:idea
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const RENDERER_TAX = pathToFileURL(path.join(__dirname, '..', 'renderer', 'lib', 'taxonomy.js')).href;
const ELECTRON_TAX = pathToFileURL(path.join(__dirname, '..', 'electron', 'taxonomy.mjs')).href;

const aiPath = path.join(__dirname, '..', 'electron', 'ai.js');
const githubPath = path.join(__dirname, '..', 'electron', 'idea-github.js');

function stub(target, exports) {
  const resolved = require.resolve(target);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

let rerankShouldFail = true;
let searchPayload = null;

stub(aiPath, {
  generateQueries: async (_text, settings) => {
    if (!settings.aiEnabled) throw new Error('AI 已关闭，无法理解想法');
    return {
      domain: '教育',
      features: ['拍照识别', '自动评分'],
      en: ['ocr', 'grading'],
      queries: ['ocr grading', 'grading homework'],
      topics: ['ocr'],
      language: ''
    };
  },
  rerank: async (_idea, candidates) => {
    if (rerankShouldFail) throw new Error('mock 超时');
    return {
      results: candidates.map((item, index) => ({
        fullName: item.fullName,
        dimensions: { fn: index === 0 ? 5 : 3, sc: 4, st: 3, ru: 4 },
        reasons: [{ dimension: 'fn', text: '功能吻合', evidence: '', verified: false }],
        matched: ['拍照识别'],
        missing: [],
        reuse: { verdict: 'recommended', note: '可复用' },
        risks: [],
        check: [],
        unverified: 0
      })),
      unverified: 0
    };
  }
});

stub(githubPath, {
  // 真实实现由 idea-selfcheck.js 覆盖，这里只保留编排层需要的契约
  resolveLanguage: (_text, language) => (language ? language : ''),
  searchAll: async () => searchPayload,
  enrichReadmes: async (items) => {
    for (const item of items) {
      item.readme = { text: `readme of ${item.fullName}`, truncated: false, ok: true };
    }
    return items;
  }
});

const ideas = require('../electron/ideas');

const NOW = new Date().toISOString();

function repo(over = {}) {
  return {
    fullName: 'acme/grader',
    owner: 'acme',
    name: 'grader',
    url: 'https://github.com/acme/grader',
    description: 'ocr homework grading system',
    language: 'Python',
    topics: ['ocr', 'education'],
    license: { spdx: 'MIT', name: 'MIT' },
    archived: false,
    disabled: false,
    stats: { stars: 2400, forks: 240, issues: 3, createdAt: NOW, pushedAt: NOW },
    recall: null,
    readme: { text: '', truncated: false, ok: false },
    rough: null,
    score: null,
    reasons: [],
    matchedFeatures: [],
    missingFeatures: [],
    reuse: null,
    risks: [],
    humanCheck: [],
    ...over
  };
}

const settings = { aiEnabled: true, provider: 'workbuddy', idea: { minStars: 50, maxIdleMonths: 24 } };

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  通过  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  失败  ${name}\n        ${err.message}`);
  }
}

(async () => {
  searchPayload = {
    items: [
      repo({ fullName: 'acme/grader' }),
      repo({ fullName: 'acme/ocr-homework' }),
      repo({ fullName: 'acme/legacy', archived: true })
    ],
    queries: [{ q: 'ocr grading', ok: true, hits: 3, error: '' }],
    rateLimit: { remaining: 8, resetAt: null }
  };

  console.log('\n首发检索');

  await check('返回结构化结果并记录脱敏', async () => {
    const result = await ideas.search({ text: '我想做 AI 作业批改系统，手机 13812345678' }, settings);
    assert.equal(result.meta.redact.count, 1);
    assert.deepEqual(result.meta.redact.labels, ['手机号']);
    assert.equal(result.items.length, 2);
    assert.equal(result.parsed.features.length, 2);
  });

  await check('归档仓库被过滤且可核对', async () => {
    const result = await ideas.search({ text: '我想做 AI 作业批改系统，手机 13812345678' }, settings);
    assert.ok(result.meta.filters.dropped.some((entry) => entry.reason === 'archived'));
  });

  await check('精排失败时降级为粗排并给出告警', async () => {
    const result = await ideas.search({ text: '我想做 AI 作业批改系统，手机 13812345678' }, settings);
    assert.equal(result.items[0].score.modeled, false);
    assert.equal(result.items[0].score.level, 'rough');
    assert.ok(result.warnings.some((text) => text.includes('精排未完成')));
  });

  await check('相同想法二次请求命中缓存', async () => {
    const result = await ideas.search({ text: '我想做 AI 作业批改系统，手机 13812345678' }, settings);
    assert.equal(result.meta.retrieval.source, 'cache');
    assert.ok(result.notice.includes('缓存'));
    assert.equal(result.items.length, 2);
  });

  console.log('\n异常与降级');

  await check('AI 关闭时明确报错，不回落到本地拼词', async () => {
    await assert.rejects(
      () => ideas.search({ text: '做一个完全不同想法的工具' }, { ...settings, aiEnabled: false }),
      /AI 已关闭/
    );
  });

  await check('所有查询都失败时抛出网络错误而不是空结果', async () => {
    searchPayload = {
      items: [],
      queries: [{ q: 'ocr grading', ok: false, hits: 0, error: '连接 GitHub 失败，请检查网络或代理' }],
      rateLimit: { remaining: null, resetAt: null }
    };
    await assert.rejects(
      () => ideas.search({ text: '网络失败场景的想法 zxcvbn' }, settings),
      /连接 GitHub 失败/
    );
  });

  await check('无候选时返回空列表并给出可操作建议', async () => {
    searchPayload = {
      items: [],
      queries: [{ q: 'very rare idea', ok: true, hits: 0, error: '' }],
      rateLimit: { remaining: 9, resetAt: null }
    };
    const result = await ideas.search({ text: '一个非常冷门的想法 qwertyuiop' }, settings);
    assert.equal(result.items.length, 0);
    assert.ok(result.warnings.some((text) => text.includes('降低 Star 下限')));
  });

  console.log('\n精排成功路径');

  await check('精排返回分数后按相似度排序并标记来源', async () => {
    rerankShouldFail = false;
    searchPayload = {
      items: [repo({ fullName: 'acme/low-sim', description: 'unrelated blog theme' }), repo({ fullName: 'acme/high-sim' })],
      queries: [{ q: 'ocr grading', ok: true, hits: 2, error: '' }],
      rateLimit: { remaining: 7, resetAt: null }
    };
    // rerank 按传入顺序给分，粗排后 high-sim 更靠前，这里只校验结构与加权总分
    const result = await ideas.search({ text: '精排成功路径的想法' }, settings);
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].score.modeled, true);
    assert.ok(result.items[0].score.total > 0 && result.items[0].score.total <= 100);
    assert.ok(result.items[0].reasons.length > 0);
    assert.equal(result.items[0].reuse.verdict, 'recommended');
  });

  console.log('\n分类体系');

  await check('渲染层与主进程的分类数据完全一致', async () => {
    const rendererTax = await import(RENDERER_TAX);
    const electronTax = await import(ELECTRON_TAX);
    assert.deepEqual(electronTax.CATEGORIES, rendererTax.CATEGORIES);
  });

  await check('分类 id 唯一且都有标签与颜色', async () => {
    const { CATEGORIES } = await import(RENDERER_TAX);
    const ids = CATEGORIES.map((item) => item.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const item of CATEGORIES) {
      assert.ok(item.label, `${item.id} 缺少 label`);
      assert.ok(item.color, `${item.id} 缺少 color`);
    }
  });

  await check('localClassify 能命中新增分类', async () => {
    const { localClassify } = await import(RENDERER_TAX);
    const cases = [
      [{ name: 'flutter-app', description: 'cross platform mobile app', topics: ['flutter', 'android'] }, 'mobile'],
      [{ name: 'k8s-helm-chart', description: 'helm charts for deployment', topics: ['kubernetes', 'helm'] }, 'devops'],
      [{ name: 'godot-game', description: 'game engine demo with shader', topics: ['game', 'godot'] }, 'game'],
      [{ name: 'solidity-defi', description: 'smart contract toolkit', topics: ['ethereum', 'solidity'] }, 'web3']
    ];
    for (const [input, expected] of cases) {
      assert.equal(localClassify(input)?.category, expected, `${input.name} 应归为 ${expected}`);
    }
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  if (failed) process.exitCode = 1;
})();
