/**
 * 想法检索链路离线自检：不联网、不调用 AI，只验证可确定性验证的部分。
 * 运行：npm run check:idea
 */
const assert = require('node:assert/strict');

const { redact } = require('../electron/idea-redact');
const { hardFilter, roughRank, activityScore, trustScore } = require('../electron/idea-filter');
const github = require('../electron/idea-github');
const ai = require('../electron/ai');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  通过  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  失败  ${name}\n        ${err.message}`);
  }
}

const NOW = new Date().toISOString();

function repo(over = {}) {
  return {
    fullName: 'acme/grader',
    description: 'AI homework grading system with OCR',
    topics: ['education', 'ocr'],
    license: { spdx: 'MIT', name: 'MIT License' },
    archived: false,
    disabled: false,
    stats: { stars: 1200, forks: 120, issues: 4, createdAt: NOW, pushedAt: NOW },
    ...over
  };
}

console.log('\n脱敏');

check('手机号与邮箱被替换且计数正确', () => {
  const out = redact('我手机 13812345678，邮箱 dev@corp.com');
  assert.equal(out.count, 2);
  assert.ok(!out.text.includes('13812345678'));
  assert.ok(out.text.includes('[已脱敏:phone]'));
  assert.ok(out.text.includes('[已脱敏:email]'));
});

check('GitHub token 与私钥块被脱敏', () => {
  const token = `ghp_${'a'.repeat(30)}`;
  const out = redact(`密钥是 ${token}`);
  assert.ok(!out.text.includes(token));
  assert.ok(out.kinds.includes('token'));
});

check('正常描述不被误伤', () => {
  const text = '我想做一个 AI 作业批改系统，支持拍照识别和自动评分';
  const out = redact(text);
  assert.equal(out.count, 0);
  assert.equal(out.text, text);
});

console.log('\n硬过滤');

check('归档仓库被剔除', () => {
  const { kept, dropped } = hardFilter([repo({ archived: true })], {});
  assert.equal(kept.length, 0);
  assert.equal(dropped[0].reason, 'archived');
});

check('长期未更新仓库保留（想法检索不做时间过滤）', () => {
  const old = new Date(Date.now() - 900 * 86400000).toISOString();
  const { kept } = hardFilter([repo({ stats: { ...repo().stats, pushedAt: old } })], {});
  assert.equal(kept.length, 1);
});

check('星标不足与排除词被剔除', () => {
  const lowStars = hardFilter([repo({ stats: { ...repo().stats, stars: 3 } })], { minStars: 50 });
  assert.equal(lowStars.dropped[0].reason, 'low-stars');

  const excluded = hardFilter([repo({ description: 'just a demo project' })], { excludeWords: 'demo' });
  assert.equal(excluded.dropped[0].reason, 'excluded');
});

check('缺少描述与 topic 的低星仓库被剔除', () => {
  const { dropped } = hardFilter(
    [repo({ description: '', topics: [], stats: { ...repo().stats, stars: 10 } })],
    {}
  );
  assert.equal(dropped[0].reason, 'low-signal');
});

check('合格仓库保留且重复项被剔除', () => {
  const { kept, dropped } = hardFilter([repo(), repo()], { minStars: 50 });
  assert.equal(kept.length, 1);
  assert.equal(dropped[0].reason, 'duplicate');
});

console.log('\n粗排与评分');

check('命中功能词的仓库排更前', () => {
  const hit = repo({ fullName: 'acme/ocr-grader', description: 'ocr grading for homework' });
  const miss = repo({ fullName: 'acme/unrelated', description: 'a static blog generator', topics: [] });
  const ranked = roughRank([miss, hit], ['ocr', 'grading']);
  assert.equal(ranked[0].fullName, 'acme/ocr-grader');
  assert.ok(ranked[0].rough.score > ranked[1].rough.score);
});

check('活跃度与可信度落在 0-5', () => {
  assert.equal(activityScore(NOW), 5);
  assert.equal(activityScore(new Date(Date.now() - 800 * 86400000).toISOString()), 0.5);
  const trust = trustScore(repo());
  assert.ok(trust >= 0 && trust <= 5);
  assert.ok(trustScore(repo({ license: { spdx: '', name: '' } })) < trust);
});

console.log('\n查询拼装');

check('筛选器只含星标与语言，不带时间范围', () => {
  const q = github.composeQuery('homework grading', {
    minStars: 100,
    pushedAfter: '2024-01-01',
    language: 'Python'
  });
  assert.equal(q, 'homework grading stars:>=100 language:Python');
  assert.ok(!q.includes('pushed:'));
});

check('无筛选条件时只保留关键词', () => {
  assert.equal(github.composeQuery('ocr grading', {}), 'ocr grading');
});

check('原文没提技术栈时不下发语言筛选', () => {
  assert.equal(github.resolveLanguage('我想做一个 AI 作业批改系统', 'Python'), '');
  assert.equal(github.resolveLanguage('做一个知识库问答工具，支持上传文档', 'TypeScript'), '');
});

check('原文提到技术栈才按标准语言名过滤', () => {
  assert.equal(github.resolveLanguage('用 Python 做一个作业批改系统', 'python'), 'Python');
  assert.equal(github.resolveLanguage('前端 TypeScript + React', 'ts'), 'TypeScript');
  assert.equal(github.resolveLanguage('用golang写个网关', 'go'), 'Go');
});

console.log('\nJSON 解析');

check('可以从 markdown 代码块中取出 JSON', () => {
  const data = ai.extractJson('```json\n{"queries":["ocr grading"]}\n```');
  assert.deepEqual(data, { queries: ['ocr grading'] });
});

check('非 JSON 回复返回 null', () => {
  assert.equal(ai.extractJson('抱歉，我无法完成'), null);
});

console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
if (failed) process.exitCode = 1;
