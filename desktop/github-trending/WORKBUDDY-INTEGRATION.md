# WorkBuddy 接入技术规格（AI 可执行版）

> **这份文档给谁看**：需要在另一个项目里复用「WorkBuddy 本机登录态 → OpenAI 兼容对话接口」的开发者或 AI 编码代理。
> **依据**：本仓库 `desktop/github-trending` v1.0.0 的实际实现（`electron/workbuddy-auth.mjs`、`electron/ai.js`、`electron/main.js`、`electron/preload.js`）。
> **性质**：读取桌面端本地凭据属于**非官方用法**，接口可能随客户端升级变化；必须保留「手动 OpenAI 兼容接口」作为回退。

---

## 0. TL;DR

1. **不做登录页、不做 OAuth**：直接读本机 WorkBuddy / CodeBuddy 桌面端缓存的登录文件，取 `accessToken`。
2. 只调两个 HTTP 接口：
   - `GET  {BACKEND}/v2/enterprises/personal/models` —— 取当前账号可用模型（含积分倍率、徽标）。
   - `POST {BACKEND}/v2/chat/completions` —— OpenAI 兼容对话补全。
3. 上游**只返回 SSE 流**，客户端强制 `stream:true`，本地聚合成标准 `chat.completion` 返回给业务层。
4. `accessToken` 过期前 60 秒用 `refreshToken` 换新，并**原子回写**登录文件，与桌面端共享同一份登录态。
5. 所有 AI 能力收敛到一个 `chat(messages, opts)` 入口；上游不认识 `reasoning_effort` 时自动去掉重试一次。
6. 凭据只存在于主进程内存；渲染层 / 前端只能拿到结果字符串或 JSON。

---

## 1. 能力边界

**能做（本项目已实证）**

| 能力 | 说明 |
| --- | --- |
| 批量文本分类 | 一次请求内给多条文本选枚举分类 |
| 批量翻译 | 英文仓库简介 → 一句话中文（保留专有名词） |
| 结构化抽取 | 强制返回 JSON（检索词、评分、概述） |
| 项目解读 | 结合 README 摘要生成概述 |
| 相关性重排 | 按维度打 0-5 分并给出可核验理由 |
| 模型发现 | 列出账号可用模型、积分倍率、限免/折扣徽标 |
| 连接自检 | 真发一次最小请求，拿到模型输出才算成功 |

**不能做 / 不要做**

- 图片、视频生成：`text-to-image` / `image-to-image` / `text-to-video` / `image-to-video` 模型会被过滤，不具备对应参数。
- 多账号共享池、代理转发、对外提供 API：本方案只服务「本机当前登录用户」。
- 浏览器纯前端直接调用：token 不能下发到前端，必须由本地后端/主进程代发。

---

## 2. 认证层

### 2.1 登录文件位置

目录下可能有**多个** `*.info`，必须取 **mtime 最新**的那个（同毫秒时优先无后缀的正式文件名）：

| 平台 | 路径 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\*.info` |
| macOS | `~/Library/Application Support/CodeBuddyExtension/Data/Public/auth/*.info` |
| Linux | `$XDG_DATA_HOME/CodeBuddyExtension/Data/Public/auth/*.info`（缺省 `~/.local/share`） |

> ⚠️ **不要按文件名排序取第一个**。桌面端重新登录时会把旧文件改名为
> `workbuddy-desktop.<ISO 时间>.<pid>.<uuid>.info` 留作归档，归档里的 token 已被服务端吊销。
> 按字典序 `workbuddy-desktop.2...` 排在 `workbuddy-desktop.info` 前面，就会读到失效 token：
> 本地看着「已登录」，模型列表和对话却一律 401。

目录不存在或没有 `.info` → 视为「未登录」，提示用户先安装并登录桌面端。

### 2.2 文件结构（只列本方案用到的字段）

```json
{
  "auth": {
    "accessToken": "eyJ...",
    "refreshToken": "xxx",
    "expiresAt": 1764000000000,
    "domain": "www.codebuddy.cn"
  },
  "account": {
    "uid": "123456",
    "enterpriseId": "ent_xxx",
    "nickname": "Dkui"
  }
}
```

字段缺失时的处理：

| 缺失 | 行为 |
| --- | --- |
| 文件不存在 | 错误码 `WORKBUDDY_NOT_LOGGED_IN` |
| JSON 解析失败 | `WORKBUDDY_AUTH_INVALID` |
| 读取 IO 失败 | `WORKBUDDY_AUTH_UNREADABLE` |
| `auth.accessToken` 为空 | `WORKBUDDY_TOKEN_MISSING` |
| `auth.refreshToken` 为空且已过期 | `WORKBUDDY_REFRESH_UNAVAILABLE` |
| `account.*` 缺失 | 请求头对应字段发空字符串，不阻断 |

### 2.3 请求头（所有接口一致）

```http
Content-Type: application/json
Accept: application/json
Authorization: Bearer <accessToken>
X-User-Id: <account.uid>
X-Enterprise-Id: <account.enterpriseId>
X-Tenant-Id: <account.enterpriseId>
X-Domain: <auth.domain 或 www.codebuddy.cn>
User-Agent: <自己的产品名>/<版本> (WorkBuddy Local)
```

`X-User-Id` 为空时上游可能返回 401/403；能取到就带上。

### 2.4 Token 刷新

```
POST {BACKEND}/v2/plugin/auth/token/refresh
Headers: 基础头（用旧 token）
         X-Refresh-Token: <refreshToken>
         X-Auth-Refresh-Source: plugin
Body: {}
```

判定成功：`code === 0` 且 `data.accessToken` 非空。新 auth：

```js
const nextAuth = { ...data, domain: data.domain || auth.domain, lastRefreshTime: Date.now() };
if (!nextAuth.expiresAt && nextAuth.expiresIn) {
  nextAuth.expiresAt = Date.now() + Number(nextAuth.expiresIn) * 1000;
}
```

回写策略：

- 写 `<file>.tmp` 再 `rename` 覆盖，避免桌面端读到半个文件；
- 回写失败**只 warn，不影响本次请求**（桌面端下次会自己刷）；
- 触发条件：`expiresAt - now < 60s`（没有 `expiresAt` 则视为未过期，靠 401 兜底）。

并发提示：本项目是单实例桌面应用、调用串行，所以没加锁。多进程/多线程接入请加**单飞（single-flight）+ 文件锁**，否则多个进程同时刷新可能互相顶掉 refreshToken。

401 兜底：任何接口拿到 401 时，**强制刷新一次并重试**（刷新失败则原样抛出首次 401，给「请重新登录」文案）。桌面端可能先一步刷新顶掉本地 token，有这一步才不会要求用户重登。

### 2.5 错误码与文案

| code | 触发 | 建议文案 |
| --- | --- | --- |
| `WORKBUDDY_NOT_LOGGED_IN` | 找不到 `.info` | 请先安装并登录 WorkBuddy 桌面端 |
| `WORKBUDDY_AUTH_INVALID` / `UNREADABLE` | 解析/读取失败 | 请在桌面端重新登录 |
| `WORKBUDDY_TOKEN_MISSING` | 无 accessToken | 同上 |
| `WORKBUDDY_REFRESH_UNAVAILABLE` | 过期且无 refreshToken | 同上 |
| `WORKBUDDY_REFRESH_FAILED` | 刷新接口失败 | 刷新登录态失败（HTTP xxx） |
| `WORKBUDDY_MODELS_FAILED` / `EMPTY` | 模型列表异常 | 获取模型列表失败：<上游 msg> |

HTTP 状态语义（对话接口）：

| 状态 | 含义 | 展示 |
| --- | --- | --- |
| 401 | token 失效/被踢 | WorkBuddy 登录已失效（401），请重新登录 |
| 403 | 无权限/内容被拦截 | 附上游 `msg` 片段 |
| 429 | 频控或积分不足 | 请求过频或积分不足（429） |
| 400 | 参数/模型不可用 | 附上游 `msg` 片段 |
| 其他 | 网关/服务异常 | `接口返回 HTTP <status> <msg 前 160 字>` |

上游业务错误：HTTP 200 但 `code !== 0`，一律按失败处理，取 `msg`。

---

## 3. 接口契约

### 3.1 模型列表

```http
GET {BACKEND}/v2/enterprises/personal/models
```

响应（关键部分）：

```json
{
  "code": 0,
  "msg": "ok",
  "data": {
    "models": [
      {
        "id": "deepseek-v4-flash",
        "name": "Deepseek-V4-Flash",
        "credits": "x0.17",
        "tags": ["badge:限时免费:#22c55e"],
        "descriptionZh": "……",
        "maxInputTokens": 128000,
        "contextWindow": { "defaultLength": 128000 },
        "isDefault": true
      }
    ]
  }
}
```

字段映射：

| 输出字段 | 来源 |
| --- | --- |
| `id` | `model.id`（必填，字符串） |
| `name` | `model.name \|\| model.id` |
| `credits` | `model.credits` 归一化为 `x0.17`（正则 `/x\s*([0-9.]+)/i`） |
| `badges` | `tags` 中以 `badge:` 开头的项，格式 `badge:文本:颜色`，颜色缺省 `#22c55e` |
| `description` | `descriptionZh \|\| descriptionEn` |
| `context` | `maxInputTokens \|\| contextWindow.defaultLength` |
| `default` | `isDefault` |

过滤：`tags` 命中 `NON_CHAT_TAGS` 的模型丢弃；结果为空按失败处理。
缓存：内存 5 分钟，`force=true` 跳过；失败时 UI 可回退到内置 id 列表（`auto`、`deepseek-v4-flash`、`deepseek-v4-pro`、`glm-5.2`、`kimi-k2.7`），**但不要用兜底列表反推模型一定可用**。

### 3.2 对话补全

```http
POST {BACKEND}/v2/chat/completions
```

请求体 = OpenAI Chat Completions 的常用字段，客户端额外强制：

```json
{
  "model": "auto",
  "messages": [{ "role": "system", "content": "..." }, { "role": "user", "content": "..." }],
  "stream": true,
  "stream_options": { "include_usage": true }
}
```

- `model` 缺省 `auto`；**非法 id 直接交给上游报错**，不要静默改成 `auto`，否则用户以为选中的模型生效了。
- 上游响应是 SSE：`data: {...}\n\n`，最后一帧 `data: [DONE]`。
- 只取 `choices[0].delta.content`（字符串），其余 delta（role、reasoning 等）忽略。
- 必须按 `\n\n` 分帧并处理**跨 chunk 边界**（UTF-8 用 `TextDecoder({stream:true})` 增量解码）。
- 本地聚合成非流式 `chat.completion` 给业务层：

```json
{
  "id": "chatcmpl-...",
  "object": "chat.completion",
  "created": 1764000000,
  "model": "deepseek-v4-flash",
  "usage": { "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0 },
  "choices": [{ "index": 0, "message": { "role": "assistant", "content": "..." }, "finish_reason": "stop" }]
}
```

- 超时 90 秒（`AbortSignal.timeout`）。
- **空内容 = 失败**：HTTP 200 但没有 `content`，通常意味着模型不可用或额度不足；连接自检尤其要这样判定，否则会误报「连接成功」。

### 3.3 推理强度

- 取值 `low | medium | high`，默认 `medium`。
- 统一入口先带 `reasoning_effort`；若抛出的错误信息里出现 `4xx`，**去掉该参数重试一次**（兼容不认识该字段的老网关）。
- 连接自检**不带** `reasoning_effort`，避免把「网关不认参」误判成「连不上」。
- 手动接口模式（`provider: manual`）同样支持，只是走 `{endpoint}/chat/completions` + `Authorization: Bearer <apiKey>`，`temperature: 0`。

---

## 4. 上层用法（提示词契约 + 降级策略）

本节是可复用的「业务配方」。所有调用都经过第 3.2 节同一个 `chat()`。

### 4.1 批量分类 + 中文简述 `enrich`

| 项 | 规格 |
| --- | --- |
| 触发 | 列表加载完自动调用（可在设置里关闭 AI） |
| 前置 | 先跑本地关键词规则；只把「规则没命中分类」或「描述非中文且无翻译缓存」的条目送 AI |
| 批量 | 每批最多 25 条；描述截 110 字符 |
| 输入 | `[{"repo":"owner/name","desc":"...","lang":"Rust"}]` |
| 输出 | `{"results":[{"repo":"owner/name","category":"ai-app","desc_zh":"中文简述"}]}` |
| 约束 | `category` 只能取给定 id，无法判断用 `other`；`desc_zh` ≤40 汉字，专有名词保留原文，不加引号；空描述返回空串 |
| 解析 | 去掉 ```json 围栏，取第一个 `{` 到最后一个 `}`；非法分类丢弃；`other` 不写缓存 |
| 缓存 | 分类/翻译各一张 `fullName → 值` 的持久缓存（随应用数据落盘） |
| 失败 | 保留本地分类结果 + 返回 `error` 文案，**不阻断列表渲染** |

### 4.2 项目概述 `summarize`（按需，不自动）

| 项 | 规格 |
| --- | --- |
| 触发 | 用户点「生成概述」；不点不发请求（控成本的关键） |
| 输入 | 仓库名、简介（≤300）、语言、topics（≤10）、stars、forks，以及 README 前 1800 字符（4 秒超时，取不到就只用简介） |
| 输出 | `{"what":"一句话≤30字","overview":"2-3句≤120字","helps":["2-4条具体问题"],"audience":"≤20字","caution":"≤40字，可为空"}` |
| 约束 | 禁止编造功能/数据/公司/路线图；信息不足时在 `caution` 写「信息有限，建议查看 README」；`helps` 不要「提高效率」这类空话；只输出 JSON |
| 后处理 | 再次按长度裁剪（60/240/4×50/40/80），全空则抛错；返回 `readmeUsed` 标记 |
| 缓存 | 进程内 `fullName|简介前80字`，24 小时；上限 200 条，LRU 式淘汰；用户点「重新生成」时 `force` 跳过 |

### 4.3 连接自检 `test`

```
system: 你只需要回复 OK 两个字母，不要输出其他内容。
user:   ping
```

- 真实发请求，不靠「本地文件存在」判断；
- 成功条件：拿到非空输出；把输出前 40 字回显给用户；
- 失败要区分：登录失效 / 未填地址 / 接口 200 但空内容 / 网络错误；
- 允许用设置面板里**尚未保存的草稿参数**发起，方便用户边改边测。

### 4.4 想法 → 检索词 `generateQueries`

输入：用户一句产品想法（≤600 字）。输出：

```json
{
  "domain": "领域",
  "features": ["2-5 条中文功能点"],
  "en": ["3-6 个英文技术关键词"],
  "queries": ["2-4 条英文 GitHub 搜索语句"],
  "topics": ["2-4 个小写连字符 topic"],
  "language": ""
}
```

硬约束：

- `language` 只能填用户原话里**真实出现**的编程语言，禁止按领域推测；没有就空串。
- `queries` 每条 2-5 个词，可用 `in:name,description`，禁止 `stars:` / `pushed:` / `license:` / 日期 / `OR`。
- AI 是唯一出词入口，失败直接报错，**不要回落本地拼词**（否则用户以为 AI 理解了）。

### 4.5 相关性重排 `rerank`

- 候选每条给：`id`、`repo`、`desc`（160）、`topics`（8）、`readme`（400）。
- 只让模型打 4 个语义维度（0-5，一位小数）：`fn` 功能匹配、`sc` 场景领域、`st` 技术栈可复用、`ru` 可复用性。
- 活跃度、可信度由**代码**计算，不交给模型。
- `reasons[].ev` 必须是该仓库 desc/topics/readme 中**连续原文片段**（≤40 字符）；本地做归一化（小写、去空白/标点/符号）后 `includes` 校验。
- **反编造规则**：某维度有分但没有任何可核验证据 → 该维度置 `null`，并累加 `unverified`。
- 总分（百分制）：

```
weights = { fn:35, sc:20, st:15, ru:15, activity:10, trust:5 }
total   = round( sum(score_i * w_i) / sum(有效 w_i) * 20 )
level   = total>=75 ? high : total>=55 ? medium : low
```

- 精排超时（本项目 4.5 秒）→ 降级为规则粗排（`rough.score * 70`），并在结果 `warnings` 里明示「未精排」。

---

## 5. 运行环境与网络

| 项 | 要求 |
| --- | --- |
| 运行时 | Node 20+（Electron 33 内置即可），需要全局 `fetch`、`AbortSignal.timeout` |
| Electron | **主进程**把 `globalThis.fetch` 换成 `net.fetch`，走 Chromium 网络栈（系统证书 + 系统代理）；Node 原生 fetch 在公司 TLS 拦截下会 `UNABLE_TO_VERIFY_LEAF_SIGNATURE` |
| 超时 | 模型列表 8s；聊天 90s；README/精排另设更短超时 |
| 后端地址 | `WB_BACKEND` 环境变量可覆盖（默认 `https://copilot.tencent.com`），便于测试/私有化 |
| 渲染层 | `contextIsolation: true` + preload；只暴露 `ai.status/test/models/summary/enrich` 这类受限 IPC，绝不下发 token |

---

## 6. 安全与合规约束

1. 凭据**只在本机进程内存**中使用：不写日志、不落自己的配置文件、不下发渲染层；登录文件是唯一真源。
2. 只读当前系统用户的登录文件，不做多账号池、不做凭据转发。
3. 该接入属于非官方用法：客户端升级可能导致路径、字段、接口变化；**必须同时支持手动 OpenAI 兼容后端**（Ollama / LM Studio / 自建网关）。
4. 429 多为频控或积分不足，禁止指数退避风暴；批量任务要合并请求（本项目 25 条/次）。
5. 生成的用户可见内容要标注 `AI 生成，可能有误`，并避免把模型输出直接当事实展示。

---

## 7. 最小实现（可直接复制到新项目）

```js
// wb-client.mjs — Node 20+ / Electron 主进程
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BACKEND = process.env.WB_BACKEND || 'https://copilot.tencent.com';
const REFRESH_MARGIN_MS = 60_000;
const TIMEOUT_MS = 90_000;

const NON_CHAT = new Set(['text-to-image', 'image-to-image', 'text-to-video', 'image-to-video']);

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

export function findAuthFile() {
  let entries = [];
  try {
    entries = fs.readdirSync(authDir());
  } catch {
    return '';
  }
  // 必须按 mtime 取最新：桌面端重新登录会把旧文件改名归档，归档里的 token 已失效
  let best = '';
  let bestScore = -Infinity;
  for (const name of entries) {
    if (!name.toLowerCase().endsWith('.info')) continue;
    const full = path.join(authDir(), name);
    let mtime = 0;
    try {
      mtime = fs.statSync(full).mtimeMs;
    } catch {
      continue;
    }
    const score = mtime * 1000 + (name === 'workbuddy-desktop.info' ? 1 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = full;
    }
  }
  return best;
}

function readSession() {
  const filePath = findAuthFile();
  if (!filePath) throw new Error('未找到 WorkBuddy 登录信息，请先登录桌面端');
  let session;
  try {
    session = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    throw new Error('WorkBuddy 登录文件无法解析，请重新登录');
  }
  const auth = session?.auth;
  if (!auth?.accessToken) throw new Error('登录文件里没有访问令牌，请重新登录');
  return { filePath, session, auth, account: session.account || {} };
}

function headers(auth, account) {
  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    Authorization: `Bearer ${auth?.accessToken || ''}`,
    'X-User-Id': account?.uid || '',
    'X-Enterprise-Id': account?.enterpriseId || '',
    'X-Tenant-Id': account?.enterpriseId || '',
    'X-Domain': auth?.domain || 'www.codebuddy.cn',
    'User-Agent': 'MyApp/1.0 (WorkBuddy Local)'
  };
}

function describe(status, text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (status === 401) return 'WorkBuddy 登录已失效（401），请打开桌面端重新登录';
  if (status === 403) return `拒绝访问（403）：${raw}`;
  if (status === 429) return '请求过频或积分不足（429），请稍后再试';
  return `接口返回 HTTP ${status} ${raw}`;
}

async function refresh(loaded) {
  const { filePath, session, auth, account } = loaded;
  if (!auth.refreshToken) throw new Error('登录已过期且无刷新令牌，请重新登录');

  const h = headers(auth, account);
  h['X-Refresh-Token'] = auth.refreshToken;
  h['X-Auth-Refresh-Source'] = 'plugin';

  const res = await fetch(`${BACKEND}/v2/plugin/auth/token/refresh`, {
    method: 'POST',
    headers: h,
    body: '{}',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const payload = await res.json().catch(() => ({}));
  const data = payload?.data;
  if (!res.ok || Number(payload?.code) !== 0 || !data?.accessToken) {
    throw new Error(`刷新登录态失败：${payload?.msg || `HTTP ${res.status}`}`);
  }

  const nextAuth = { ...data, domain: data.domain || auth.domain, lastRefreshTime: Date.now() };
  if (!nextAuth.expiresAt && nextAuth.expiresIn) {
    nextAuth.expiresAt = Date.now() + Number(nextAuth.expiresIn) * 1000;
  }
  try {
    const tmp = `${filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...session, auth: nextAuth }, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } catch {
    /* 回写失败不影响本次请求 */
  }
  return { ...loaded, auth: nextAuth };
}

async function getSession() {
  const loaded = readSession();
  const expiresAt = Number(loaded.auth.expiresAt || 0);
  if (expiresAt && Date.now() >= expiresAt - REFRESH_MARGIN_MS) return refresh(loaded);
  return loaded;
}

export async function chat(messages, { model = 'auto', effort = 'medium' } = {}) {
  const send = async (useEffort) => {
    const loaded = await getSession();
    const body = {
      model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      ...(useEffort ? { reasoning_effort: effort } : {})
    };
    const res = await fetch(`${BACKEND}/v2/chat/completions`, {
      method: 'POST',
      headers: headers(loaded.auth, loaded.account),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!res.ok) throw new Error(describe(res.status, await res.text().catch(() => '')));
    return aggregate(res, model);
  };

  try {
    return await send(true);
  } catch (err) {
    if (!/4\d\d/.test(String(err?.message || ''))) throw err;
    return send(false);
  }
}

function aggregate(res, fallbackModel) {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let content = '';
  let finishReason = null;
  let usage = null;
  let id = '';
  let created = 0;
  let model = fallbackModel;

  const handle = (block) => {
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
    id = id || chunk?.id || '';
    created = created || chunk?.created || 0;
    model = chunk?.model || model;
    if (typeof choice?.delta?.content === 'string') content += choice.delta.content;
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (chunk?.usage) usage = chunk.usage;
  };

  // 用 body 的 reader 逐块处理，保证跨 chunk 的 UTF-8 与帧边界正确
  return (async () => {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let i;
      while ((i = buffer.indexOf('\n\n')) !== -1) {
        handle(buffer.slice(0, i));
        buffer = buffer.slice(i + 2);
      }
    }
    if (buffer.trim()) handle(buffer);

    return {
      id: id || `workbuddy-${Date.now()}`,
      object: 'chat.completion',
      created: created || Math.floor(Date.now() / 1000),
      model,
      usage,
      choices: [
        { index: 0, message: { role: 'assistant', content }, finish_reason: finishReason || 'stop' }
      ]
    };
  })();
}

let modelsCache = { at: 0, list: [] }; // 5 分钟内存缓存

export async function listModels({ force = false } = {}) {
  if (!force && modelsCache.list.length && Date.now() - modelsCache.at < 300_000) {
    return modelsCache.list;
  }

  const loaded = await getSession();
  const res = await fetch(`${BACKEND}/v2/enterprises/personal/models`, {
    headers: headers(loaded.auth, loaded.account),
    signal: AbortSignal.timeout(8000)
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || Number(payload?.code) !== 0) {
    throw new Error(`获取模型列表失败：${payload?.msg || `HTTP ${res.status}`}`);
  }

  const list = (payload?.data?.models || [])
    .filter((m) => m && typeof m.id === 'string' && m.id)
    .filter((m) => !(m.tags || []).some((tag) => NON_CHAT.has(String(tag))))
    .map((m) => ({
      id: m.id,
      name: m.name || m.id,
      credits: /x\s*([0-9.]+)/i.test(String(m.credits || ''))
        ? `x${String(m.credits).match(/x\s*([0-9.]+)/i)[1]}`
        : String(m.credits || ''),
      badges: (m.tags || [])
        .filter((tag) => String(tag).startsWith('badge:'))
        .map((tag) => {
          const [, text, color] = String(tag).split(':');
          return { text: text || '', color: color || '#22c55e' };
        })
        .filter((b) => b.text),
      description: m.descriptionZh || m.descriptionEn || '',
      context: Number(m.maxInputTokens || m.contextWindow?.defaultLength || 0),
      default: Boolean(m.isDefault)
    }));

  if (!list.length) throw new Error('接口没有返回可用模型');
  modelsCache = { at: Date.now(), list };
  return list;
}
```

> `chat()` 返回 Promise（内部异步聚合），调用方 `const { choices } = await chat(...)`。

---

## 8. 接入检查清单

- [ ] 三平台登录文件路径都能找到，取 **mtime 最新**的 `.info`（不能按文件名排序）
- [ ] 401 会强制刷新登录态重试一次
- [ ] 未登录/解析失败给出「去桌面端重新登录」而不是泛化报错
- [ ] 过期前 60s 刷新；回写用 tmp + rename；失败不影响本次请求
- [ ] 四个 `X-*` 头齐全，`X-Tenant-Id` 与 `X-Enterprise-Id` 同值
- [ ] 请求强制 `stream:true`，SSE 解析处理跨 chunk 与 `[DONE]`
- [ ] 空 `content` 判为失败（尤其连接自检）
- [ ] `reasoning_effort` 遇到 4xx 去掉重试一次
- [ ] 401 / 403 / 429 / 400 有独立文案，透出上游 `msg` 片段
- [ ] 模型列表过滤图片/视频模型，5 分钟内存缓存，支持 `force`
- [ ] 手动 OpenAI 兼容后端可用，AI 不可用时业务降级不中断
- [ ] token 不出主进程、不进日志、不进前端

---

## 9. 已知失败模式

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| `UNABLE_TO_VERIFY_LEAF_SIGNATURE` | Node fetch 不走系统证书（公司 TLS 拦截） | Electron 用 `net.fetch`；纯 Node 配 `NODE_EXTRA_CA_CERTS` 或用 undici Agent |
| 桌面端已登录却稳定 401 | 读到了归档文件 `workbuddy-desktop.<时间戳>.<pid>.<uuid>.info` 里的旧 token（文件名排序导致） | 按 mtime 取最新 `.info` |
| 401 反复出现 | refreshToken 被其他进程刷新掉 | 加文件锁/单飞；401 强制刷新重试一次；或提示用户重登 |
| 401 但文件看起来正常 | 桌面端已退出登录、token 被吊销 | 只能重登 |
| 200 但内容为空 | 模型不可用 / 额度不足 / 仅返回 reasoning | 判失败，引导换模型或看积分 |
| 400 `model not found` | 用了内置兜底列表里的旧 id | 以 `listModels` 结果为准 |
| 429 | 频控 / 积分不足 | 合并批请求、降低并发、稍后重试 |
| 模型列表接口失败 | 私有化部署或接口变更 | 回退内置 id 列表并显示具体错误 |
| README 抓不到 | 网络/仓库无 README | 概述只用简介，标 `readmeUsed=false` |

---

## 10. 源码索引（本项目对照）

| 文件 | 内容 |
| --- | --- |
| `electron/workbuddy-auth.mjs` | 登录文件读取、刷新、headers、模型列表、SSE 聚合、自检状态摘要 |
| `electron/ai.js` | 统一 `chat()`、`enrich` / `summarize` / `test` / `generateQueries` / `rerank` |
| `electron/main.js` | `net.fetch` 注入、AI 相关 IPC、设置与缓存的落盘 |
| `electron/preload.js` | 渲染层可见的受限 AI API（`status/test/models/summary/enrich`） |
| `electron/ideas.js` | 想法检索流水线与精排降级 |
| `README.md` § AI 接入 | 面向用户的说明与限制 |
