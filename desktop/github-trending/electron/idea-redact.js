/**
 * 本地脱敏：想法文本在离开本机（发给 AI / GitHub）前先抹掉可识别的隐私信息。
 * 原则是保守匹配——宁可漏，也不要破坏语义把整段描述改烂。
 */

const RULES = [
  { kind: 'private-key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { kind: 'url-credential', pattern: /\bhttps?:\/\/[^\s/:@]+:[^\s/@]+@/gi },
  {
    kind: 'token',
    pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16})\b/g
  },
  {
    kind: 'id-card',
    pattern: /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g
  },
  { kind: 'phone', pattern: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  { kind: 'email', pattern: /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g },
  { kind: 'ipv4', pattern: /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g },
  { kind: 'internal-host', pattern: /\b(?:[a-z0-9-]+\.)+(?:corp|internal|intranet|lan)\b/gi }
];

const KIND_LABELS = {
  'private-key': '私钥',
  'url-credential': 'URL 凭据',
  token: '访问令牌',
  'id-card': '身份证号',
  phone: '手机号',
  email: '邮箱',
  ipv4: 'IP 地址',
  'internal-host': '内网域名'
};

/**
 * @param {string} input
 * @returns {{text: string, count: number, kinds: string[], labels: string[]}}
 */
function redact(input) {
  const text = String(input ?? '');
  if (!text) return { text: '', count: 0, kinds: [], labels: [] };

  let out = text;
  let count = 0;
  const kinds = [];

  for (const rule of RULES) {
    out = out.replace(rule.pattern, () => {
      count += 1;
      if (!kinds.includes(rule.kind)) kinds.push(rule.kind);
      return `[已脱敏:${rule.kind}]`;
    });
  }

  return {
    text: out,
    count,
    kinds,
    labels: kinds.map((kind) => KIND_LABELS[kind] || kind)
  };
}

module.exports = { redact, KIND_LABELS };
