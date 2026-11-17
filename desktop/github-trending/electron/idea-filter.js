/**
 * 硬过滤 + 规则粗排。
 * 硬过滤在 LLM 之前跑，砍掉归档/僵尸/排除词仓库，减少 token 与耗时；
 * 粗排既用于从候选池里挑 Top N，也用作 LLM 重排失败时的兜底分数。
 */

const MONTH_MS = 30 * 86400000;

const DROP_LABELS = {
  archived: '已归档',
  disabled: '已停用',
  inactive: '长期未更新',
  'low-stars': '星标不足',
  excluded: '命中排除词',
  'low-signal': '缺少描述与 topic',
  duplicate: '重复'
};

function monthsSince(iso) {
  if (!iso) return Infinity;
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return Infinity;
  return Math.max(0, (Date.now() - time) / MONTH_MS);
}

/** 0-5 分：越近推送越活跃 */
function activityScore(pushedAt) {
  const months = monthsSince(pushedAt);
  if (months === Infinity) return 0.5;
  if (months < 3) return 5;
  if (months < 6) return 4;
  if (months < 12) return 3;
  if (months < 24) return 1.5;
  return 0.5;
}

/** 0-5 分：星标量级 + fork 比 + 是否有 License，不参与 LLM 打分，避免热度主导相关性 */
function trustScore(item) {
  const stars = Number(item?.stats?.stars) || 0;
  const forks = Number(item?.stats?.forks) || 0;
  let score = Math.min(4, Math.log10(stars + 1) * 1.1);
  if (stars > 0 && forks / stars > 0.1) score += 0.4;
  if (item?.license?.spdx) score += 0.6;
  return Number(Math.max(0, Math.min(5, score)).toFixed(2));
}

function parseExcludeWords(value) {
  return String(value || '')
    .split(/[,，;；\s]+/)
    .map((word) => word.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * 想法检索覆盖整个 GitHub，不按最近推送时间过滤：
 * 老但经典的仓库照样保留，活跃度只参与打分，不参与淘汰。
 * @param {object[]} candidates
 * @param {{minStars?:number, excludeWords?:string|string[]}} options
 */
function hardFilter(candidates, options = {}) {
  const minStars = Number(options.minStars) || 0;
  const excludeWords = Array.isArray(options.excludeWords)
    ? options.excludeWords.map((w) => String(w).trim().toLowerCase()).filter(Boolean)
    : parseExcludeWords(options.excludeWords);

  const kept = [];
  const dropped = [];
  const seen = new Set();

  for (const item of candidates || []) {
    const fullName = item?.fullName || 'unknown';
    const drop = (reason) => dropped.push({ fullName, reason, label: DROP_LABELS[reason] || reason });

    if (!item?.fullName) {
      drop('low-signal');
      continue;
    }
    if (seen.has(fullName)) {
      drop('duplicate');
      continue;
    }
    seen.add(fullName);

    const haystack = `${fullName} ${item.description || ''}`.toLowerCase();

    if (item.archived) {
      drop('archived');
      continue;
    }
    if (item.disabled) {
      drop('disabled');
      continue;
    }
    if ((item.stats?.stars || 0) < minStars) {
      drop('low-stars');
      continue;
    }
    if (excludeWords.length && excludeWords.some((word) => haystack.includes(word))) {
      drop('excluded');
      continue;
    }
    if (!item.description && !(item.topics || []).length && (item.stats?.stars || 0) < 50) {
      drop('low-signal');
      continue;
    }

    kept.push(item);
  }

  return { kept, dropped };
}

/**
 * 规则粗排：功能词命中 40% + topic 命中 25% + 活跃度 20% + 可信度 15%
 * @param {object[]} candidates
 * @param {string[]} features 英文/中文关键词
 */
function roughRank(candidates, features = []) {
  const words = [...new Set((features || []).map((word) => String(word || '').trim().toLowerCase()).filter(Boolean))];

  return (candidates || [])
    .map((item) => {
      const topics = (item.topics || []).map((topic) => topic.toLowerCase());
      const haystack = `${item.fullName} ${item.description || ''} ${topics.join(' ')}`.toLowerCase();

      const hitFeatures = words.filter((word) => haystack.includes(word));
      const hitTopics = topics.filter((topic) => words.some((word) => word.includes(topic) || topic.includes(word)));

      const featureHit = words.length ? hitFeatures.length / words.length : 0;
      const topicHit = hitTopics.length ? Math.min(1, hitTopics.length / 3) : 0;
      const activity = activityScore(item.stats?.pushedAt) / 5;
      const trust = trustScore(item) / 5;

      const score = featureHit * 0.4 + topicHit * 0.25 + activity * 0.2 + trust * 0.15;

      return {
        ...item,
        rough: {
          score: Number(score.toFixed(4)),
          hitFeatures,
          hitTopics: hitTopics.slice(0, 6)
        }
      };
    })
    .sort((a, b) => b.rough.score - a.rough.score);
}

module.exports = {
  hardFilter,
  roughRank,
  activityScore,
  trustScore,
  monthsSince,
  parseExcludeWords,
  DROP_LABELS
};
