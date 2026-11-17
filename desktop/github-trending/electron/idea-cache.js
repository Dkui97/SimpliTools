/**
 * 想法检索的进程内缓存（TTL + 容量上限）。
 * GitHub 搜索接口未认证只有 10 次/分钟，缓存是硬性需求而不是优化项。
 */
const crypto = require('node:crypto');

const MAX_ENTRIES = 200;
const store = new Map();

const TTL = {
  result: 30 * 60 * 1000,
  readme: 7 * 24 * 60 * 60 * 1000,
  queries: 24 * 60 * 60 * 1000
};

function hash(value) {
  return crypto.createHash('sha1').update(String(value), 'utf8').digest('hex').slice(0, 16);
}

function get(key) {
  const entry = store.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    store.delete(key);
    return null;
  }
  // 命中后刷新 LRU 顺序
  store.delete(key);
  store.set(key, entry);
  return entry.value;
}

function set(key, value, ttlMs = TTL.result) {
  if (store.has(key)) store.delete(key);
  store.set(key, { value, expiresAt: Date.now() + ttlMs });
  while (store.size > MAX_ENTRIES) {
    const oldest = store.keys().next().value;
    store.delete(oldest);
  }
  return value;
}

function buildKey(parts) {
  return hash(JSON.stringify(parts));
}

function clear() {
  store.clear();
}

function stats() {
  return { size: store.size, max: MAX_ENTRIES };
}

module.exports = { get, set, buildKey, clear, stats, TTL, hash };
