/**
 * WorkBuddy 登录态复用模块
 *
 * 读取本机 WorkBuddy/CodeBuddy 桌面端的登录文件，用其 accessToken 调用官方
 * OpenAI 兼容接口；token 临期时用 refreshToken 刷新并原子回写，与桌面端共享同一份登录态。
 *
 * 安全约束：
 * - 凭据只在本地进程内使用，绝不回传给浏览器扩展或写进日志
 * - 只适用于本机应用，不做多账号共享池
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BACKEND = process.env.WB_BACKEND || 'https://copilot.tencent.com';
const DEFAULT_DOMAIN = 'www.codebuddy.cn';
const REFRESH_MARGIN_MS = 60 * 1000;
const AUTH_SUFFIX = '.info';
const REQUEST_TIMEOUT_MS = 90 * 1000;

/** 拉取失败时的兜底模型 id（真实列表由 listModels 从接口获取） */
export const MODELS = ['auto', 'deepseek-v4-flash', 'deepseek-v4-pro', 'glm-5.2', 'kimi-k2.7'];

const MODELS_TTL_MS = 5 * 60 * 1000;
const MODELS_TIMEOUT_MS = 8000;
/** 图片 / 视频模型不能用来做分类翻译，过滤掉 */
const NON_CHAT_TAGS = new Set(['text-to-image', 'image-to-image', 'text-to-video', 'image-to-video']);

let modelsCache = { at: 0, list: [] };

function parseBadges(tags) {
  return (Array.isArray(tags) ? tags : [])
    .map(String)
    .filter((tag) => tag.startsWith('badge:'))
    .map((tag) => {
      const [, text, color] = tag.split(':');
      return { text: String(text || '').trim(), color: color || '#22c55e' };
    })
    .filter((badge) => badge.text);
}

function normalizeCredits(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const match = text.match(/x\s*([0-9.]+)/i);
  return match ? `x${match[1]}` : text;
}

/**
 * 读取当前账号可用的全部对话模型（含积分倍率与「限时免费 / 夜间折扣」徽标）。
 * 与桌面端一致：GET /v2/enterprises/personal/models
 */
export async function listModels({ force = false, timeoutMs = MODELS_TIMEOUT_MS } = {}) {
  if (!force && modelsCache.list.length && Date.now() - modelsCache.at < MODELS_TTL_MS) {
    return modelsCache.list;
  }

  let res;
  try {
    res = await sendWithAuth('/v2/enterprises/personal/models', { method: 'GET' }, timeoutMs);
  } catch (err) {
    throw new Error(`连不上 WorkBuddy 服务：${err.message}`);
  }

  if (!res.ok) {
    let text = '';
    try {
      text = await res.text();
    } catch {
      /* ignore */
    }
    fail('WORKBUDDY_MODELS_FAILED', describeFailure(res.status, text));
  }

  const payload = await res.json();
  if (Number(payload?.code) !== 0) {
    fail('WORKBUDDY_MODELS_FAILED', `获取模型列表失败：${payload?.msg || '返回内容异常'}`);
  }

  const raw = Array.isArray(payload?.data?.models) ? payload.data.models : [];
  const list = raw
    .filter((model) => model && typeof model.id === 'string' && model.id)
    .filter((model) => {
      const tags = Array.isArray(model.tags) ? model.tags.map(String) : [];
      return !tags.some((tag) => NON_CHAT_TAGS.has(tag));
    })
    .map((model) => ({
      id: model.id,
      name: model.name || model.id,
      credits: normalizeCredits(model.credits),
      badges: parseBadges(model.tags),
      description: model.descriptionZh || model.descriptionEn || '',
      context: Number(model.maxInputTokens || model.contextWindow?.defaultLength || 0),
      default: Boolean(model.isDefault)
    }));

  if (!list.length) fail('WORKBUDDY_MODELS_EMPTY', '接口没有返回可用模型');
  modelsCache = { at: Date.now(), list };
  return list;
}

function authDir() {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  }
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    return path.join(local, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
  }
  const dataHome = process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
  return path.join(dataHome, 'CodeBuddyExtension', 'Data', 'Public', 'auth');
}

/** 桌面端当前使用的登录文件（不带时间戳后缀的那个） */
const CURRENT_AUTH_NAME = 'workbuddy-desktop.info';

/**
 * 挑选登录文件：**按写入时间取最新**，不能用文件名排序。
 * 桌面端重新登录时会把旧文件改名为
 * `workbuddy-desktop.<ISO 时间>.<pid>.<uuid>.info` 留作归档，
 * 归档文件里的 token 已被服务端吊销；按文件名排序会先命中归档文件（'2' < 'i'），
 * 于是本地看着「已登录」而接口一律 401。
 */
export function findAuthFile() {
  const dir = authDir();
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return '';
  }

  let best = '';
  let bestScore = -Infinity;
  for (const name of entries) {
    if (!name.toLowerCase().endsWith(AUTH_SUFFIX)) continue;
    const full = path.join(dir, name);
    let mtime = 0;
    try {
      mtime = fs.statSync(full).mtimeMs;
    } catch {
      continue;
    }
    // 同毫秒写入时优先无时间戳后缀的正式文件
    const score = mtime * 1000 + (name === CURRENT_AUTH_NAME ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = full;
    }
  }
  return best;
}

function fail(code, message) {
  const err = new Error(message);
  err.code = code;
  throw err;
}

export function readSession(filePath) {
  const file = filePath || findAuthFile();
  if (!file) {
    fail('WORKBUDDY_NOT_LOGGED_IN', '未找到 WorkBuddy 登录信息，请先安装并登录 WorkBuddy 桌面端');
  }
  let session;
  try {
    session = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    fail(
      err instanceof SyntaxError ? 'WORKBUDDY_AUTH_INVALID' : 'WORKBUDDY_AUTH_UNREADABLE',
      'WorkBuddy 登录文件无法读取或解析，请在桌面端重新登录'
    );
  }
  if (!session?.auth?.accessToken) {
    fail('WORKBUDDY_TOKEN_MISSING', '登录文件里没有访问令牌，请在桌面端重新登录');
  }
  return { filePath: file, session, auth: session.auth, account: session.account || {} };
}

function isExpired(auth) {
  const expiresAt = Number(auth?.expiresAt || 0);
  return Boolean(expiresAt) && Date.now() >= expiresAt - REFRESH_MARGIN_MS;
}

function buildHeaders(auth, account) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${auth?.accessToken || ''}`,
    'X-User-Id': account?.uid || '',
    'X-Enterprise-Id': account?.enterpriseId || '',
    'X-Tenant-Id': account?.enterpriseId || '',
    'X-Domain': auth?.domain || DEFAULT_DOMAIN,
    'User-Agent': 'SimpliTools-Bridge/1.0 (WorkBuddy Local)'
  };
}

async function refreshSession(loaded) {
  const { filePath, session, auth, account } = loaded;
  if (!auth.refreshToken) {
    fail('WORKBUDDY_REFRESH_UNAVAILABLE', '登录已过期且无刷新令牌，请在桌面端重新登录');
  }

  const headers = buildHeaders(auth, account);
  headers['X-Refresh-Token'] = auth.refreshToken;
  headers['X-Auth-Refresh-Source'] = 'plugin';

  let payload;
  try {
    const res = await fetch(`${BACKEND}/v2/plugin/auth/token/refresh`, {
      method: 'POST',
      headers,
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
    payload = await res.json();
    if (!res.ok) fail('WORKBUDDY_REFRESH_FAILED', `刷新登录态失败（HTTP ${res.status}）`);
  } catch (err) {
    if (err.code === 'WORKBUDDY_REFRESH_FAILED') throw err;
    fail('WORKBUDDY_REFRESH_FAILED', `刷新登录态失败：${err.message}`);
  }

  const data = payload?.data;
  if (Number(payload?.code) !== 0 || !data?.accessToken) {
    fail('WORKBUDDY_REFRESH_FAILED', `刷新登录态失败：${payload?.msg || '返回内容异常'}`);
  }

  const nextAuth = { ...data, domain: data.domain || auth.domain, lastRefreshTime: Date.now() };
  if (!nextAuth.expiresAt && nextAuth.expiresIn) {
    nextAuth.expiresAt = Date.now() + Number(nextAuth.expiresIn) * 1000;
  }

  try {
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...session, auth: nextAuth }, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    console.warn('[workbuddy] 回写登录文件失败（桌面端下次会自行刷新）:', err.message);
  }

  return { ...loaded, auth: nextAuth };
}

async function getSession() {
  const loaded = readSession();
  return isExpired(loaded.auth) ? refreshSession(loaded) : loaded;
}

function describeFailure(status, text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  let message = '';
  try {
    const parsed = JSON.parse(raw);
    message = parsed?.msg || parsed?.error_msg || parsed?.message || '';
  } catch {
    /* 不是 JSON，直接用原文 */
  }
  const snippet = String(message || raw).slice(0, 160);

  if (status === 401) return 'WorkBuddy 登录已失效（401），请打开桌面端重新登录';
  if (status === 403) return `WorkBuddy 拒绝访问（403）：账号无权或内容被拦截。${snippet}`;
  if (status === 429) return '请求过频或积分不足（429），请稍后再试';
  if (status === 400 && message) return `WorkBuddy 拒绝了请求（400）：${snippet}`;
  return `WorkBuddy 接口返回 HTTP ${status} ${snippet}`;
}

/**
 * 带登录态发请求；遇到 401 时强制刷新一次再重试。
 * 桌面端可能先一步刷新并顶掉本地 token，这样能自动跟上，不必让用户重登；
 * 刷新失败则原样返回首次 401 响应，由上层给「请重新登录」文案。
 */
async function sendWithAuth(pathname, init = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const attempt = (loaded) =>
    fetch(`${BACKEND}${pathname}`, {
      ...init,
      headers: buildHeaders(loaded.auth, loaded.account),
      signal: AbortSignal.timeout(timeoutMs)
    });

  const loaded = await getSession();
  const first = await attempt(loaded);
  if (first.status !== 401) return first;

  try {
    await first.body?.cancel();
  } catch {
    /* ignore */
  }

  try {
    return await attempt(await refreshSession(readSession(loaded.filePath)));
  } catch {
    return attempt(loaded); // 刷新失败：用当前 token 再发一次，让上层拿到真实 401
  }
}

async function requestUpstream(body) {
  let res;
  try {
    res = await sendWithAuth('/v2/chat/completions', {
      method: 'POST',
      body: JSON.stringify(body)
    });
  } catch (err) {
    throw new Error(`连不上 WorkBuddy 服务：${err.message}`);
  }
  if (!res.ok) {
    let text = '';
    try {
      text = await res.text();
    } catch {
      /* ignore */
    }
    const err = new Error(describeFailure(res.status, text));
    err.status = res.status;
    throw err;
  }
  return res;
}

/** 逐块解析上游 SSE，产出标准 chat.completion.chunk */
export async function* iterateChunks(response, fallbackModel) {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  function* parseEvent(block) {
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('');
    if (!data || data === '[DONE]') return;
    let chunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      return;
    }
    const choice = chunk?.choices?.[0];
    yield {
      id: chunk?.id || '',
      object: 'chat.completion.chunk',
      created: chunk?.created || Math.floor(Date.now() / 1000),
      model: chunk?.model || fallbackModel,
      choices: [
        {
          index: 0,
          delta: { content: typeof choice?.delta?.content === 'string' ? choice.delta.content : '' },
          finish_reason: choice?.finish_reason || null
        }
      ],
      usage: chunk?.usage || null
    };
  }

  for await (const part of response.body) {
    buffer += decoder.decode(part, { stream: true });
    let i;
    while ((i = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);
      yield* parseEvent(block);
    }
  }
  if (buffer.trim()) yield* parseEvent(buffer);
}

async function aggregate(response, fallbackModel) {
  let content = '';
  let finishReason = null;
  let usage = null;
  let id = '';
  let created = 0;
  let model = fallbackModel;

  for await (const chunk of iterateChunks(response, fallbackModel)) {
    id = id || chunk.id;
    created = created || chunk.created;
    model = chunk.model || model;
    if (chunk.choices[0]?.delta?.content) content += chunk.choices[0].delta.content;
    if (chunk.choices[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason;
    if (chunk.usage) usage = chunk.usage;
  }

  return {
    id: id || `workbuddy-${Date.now()}`,
    object: 'chat.completion',
    created: created || Math.floor(Date.now() / 1000),
    model,
    usage,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: finishReason || 'stop' }]
  };
}

/** 非流式：返回标准 chat.completion；stream=true 时返回 chunk 异步迭代器 */
export async function createChatCompletion(params = {}) {
  const body = {
    ...params,
    model: params.model || 'auto',
    stream: true,
    stream_options: params.stream_options || { include_usage: true }
  };
  const res = await requestUpstream(body);
  return params.stream ? iterateChunks(res, body.model) : aggregate(res, body.model);
}

/** 登录态摘要（token 只出掩码），供桥接启动日志使用 */
export function getStatus() {
  const filePath = findAuthFile();
  const mask = (v) => (String(v || '').length > 8 ? `${v.slice(0, 4)}****${v.slice(-4)}` : '****');
  try {
    const loaded = readSession(filePath);
    return {
      loggedIn: true,
      nickname: loaded.account.nickname || '',
      uidMasked: mask(loaded.account.uid),
      domain: loaded.auth.domain || '',
      filePath,
      error: ''
    };
  } catch (err) {
    return { loggedIn: false, nickname: '', uidMasked: '', domain: '', filePath, error: err.message };
  }
}
