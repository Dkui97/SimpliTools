# GitHub Trending

一个桌面端的 GitHub 热门仓库阅读器：打开就能看到当天趋势，按分类整理，英文描述自动翻译成中文。

位置：`desktop/github-trending`（SimpliTools 的第一个桌面程序）。

## 解决什么问题

每天刷 GitHub Trending 要开浏览器、翻长页面、英文描述还要自己读。这个程序把它变成三件事：

1. **一眼看完**：今日 / 本周 / 本月 + 语言筛选，列表按今日星标排序。
2. **自动归类**：本地关键词规则先分类，规则覆盖不到的再交给 AI 补全，侧栏按分类计数导航。
3. **看懂内容**：英文描述自动翻译成一句话中文，支持搜索中文与英文关键词。

顺带解决两个折腾点：不用装浏览器插件、不用单独维护一个本地桥接进程。

## 安装

双击 `release/GitHubRanking-Setup-1.0.0.exe`，选择安装目录即可（应用名显示为「GitHub排行榜」）。也可以直接用 `release/win-unpacked/GitHub排行榜.exe` 免安装运行。

## 使用

- **时间范围**：左侧「今日 / 本周 / 本月」，切换后立即重新抓取。
- **分类**：侧栏按数量排序，点分类只看该类；「全部」恢复。
- **搜索**：顶部搜索框，匹配仓库名、英文描述、中文简述（`/` 聚焦）。
- **排序**：「按今日星标 / 按总星标 / 按名称」。
- **仅新项目**：只看 30 天内创建的仓库。
- **详情**：点任意卡片，右侧依次是 AI 项目概述、指标卡（今日新增、总星标、Fork、语言、创建时间、最近推送），可「在浏览器打开」或「复制链接」。
- **项目概述**：标题下方的「生成概述」按钮，点击后 AI 读取简介与 README，给出「这个项目做什么 / 能帮你解决什么问题」；不点不调用，生成后按钮变「重新生成」。点标题可折叠，内容过长在卡片内滚动。
- **设置**（右上齿轮）：主题样式、AI 设置（含测试连接）、版本更新、缓存与数据。

快捷键：`↑/↓` 或 `j/k` 切换仓库，`Enter` 打开，`/` 搜索，`Ctrl+R` 刷新，`Esc` 关闭设置。

## 技术栈

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 外壳 | Electron 33 | 单实例锁、`titleBarStyle: hidden` + `titleBarOverlay`，窗口按钮交给系统 |
| 主进程 | Node 20（Electron 内置） | 抓取、缓存、AI 调用、剪贴板、外链 |
| 网络 | `net.fetch`（Chromium 网络栈） | 走系统证书与系统代理，公司 TLS 拦截环境下也能用；Node 原生 fetch 会报 `UNABLE_TO_VERIFY_LEAF_SIGNATURE` |
| 渲染层 | 原生 HTML/CSS/ES Module | 无框架，单文件样式，方便换主题 |
| 打包 | electron-builder | NSIS 安装包，rcedit 写入图标与版本信息 |
| 更新 | electron-updater 6 | 走 GitHub Releases，启动后自动检查、用户确认后下载安装 |
| 安全 | `contextIsolation` + preload | 渲染层拿不到 Node，仅暴露设置 / 缓存 / 抓取 / AI / 想法 / 更新等受限 IPC |

## 架构

```
renderer/app.js
  ├─ window.api.trending()   → IPC → main.js 抓 github.com/trending，返回 HTML
  ├─ 渲染层用 DOMParser 解析  → 得到仓库列表（rank / 星标 / 语言 / 今日新增）
  ├─ window.api.meta()       → IPC → GitHub REST /repos/{owner}/{name}（带本地永久缓存）
  └─ window.api.ai.enrich()  → IPC → ai.js（本地规则 + AI 批量分类/翻译）
```

- **解析在渲染层**：主进程只负责网络，避免为了 DOM 解析引入额外依赖。
- **AI 一次批量**：25 个仓库一次请求，返回 JSON；失败的条目保留本地分类结果。
- **缓存双层**：`data.json` 存当日快照、分类/翻译缓存、仓库元信息（创建时间等基本不变的数据永久缓存）。

## AI 接入

> 接口契约、错误码、提示词规格与可直接复制的最小实现，见 [`WORKBUDDY-INTEGRATION.md`](WORKBUDDY-INTEGRATION.md)（给其他项目 / AI 复用的技术描述）。

设置 → 模型服务，二选一：

| 模式 | 行为 |
| --- | --- |
| WorkBuddy（默认） | 读取本机 WorkBuddy 桌面端登录文件 `%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\*.info`，用其 accessToken 调官方 OpenAI 兼容接口；token 临期用 refreshToken 刷新并原子回写。**不需要再启动桥接进程** |
| 手动接口 | 填任意 OpenAI 兼容地址 / 模型名 / API Key，适合 Ollama、LM Studio、自建网关 |

### 模型列表与消耗

模型下拉不是写死的：启动后在后台拉取 `GET /v2/enterprises/personal/models`（与 WorkBuddy 桌面端同一个接口），展示当前账号可用的全部对话模型，并在名称后标注积分倍率与徽标：

```
Deepseek-V4-Flash · x0.17
Hy4 flash · x0.00 · 限时免费
GLM-5.2 · x0.79 · 夜间折扣
```

- 只保留对话模型，`text-to-image` / `image-to-image` / `text-to-video` / `image-to-video` 会被过滤；
- 结果在主进程缓存 5 分钟，下拉旁的刷新按钮会 `force` 重新拉取并提示数量；
- 拉取失败时退回内置 id 列表，并在提示区显示具体错误。

### 连接自检

「测试连接」是真实调用，不是读本地文件判断：它会用当前选中的模型发一次 `ping`，只有拿到模型输出才算成功；HTTP 4xx（token 失效、模型不可用、限流）与「接口 200 但内容为空」都会判为失败，并把上游 `msg` 显示出来。

### 项目概述（按需生成）

详情面板标题下方的「生成概述」不会自动触发，只有点击才发一次请求；生成后点「项目概述」标题可折叠，超长内容在卡片内滚动（带底部渐隐提示）：

- 输入：仓库名、简介、语言、topics、星标/Fork，并尝试抓取 README 前 1800 字符（拿不到就只用简介）；
- 输出：一句话定位、2-3 句概述、2-4 条「能解决什么问题」、适用人群、注意事项；
- 约束：提示词禁止编造功能与数据，信息不足时要求写入注意事项；返回内容按长度裁剪；
- 缓存：主进程按「仓库 + 简介」缓存 24 小时，首次点击走缓存，按钮变「重新生成」时才 `force` 重算；
- 标注：区块带 `AI` 标识与「AI 生成，可能有误」，并注明是否依据 README。

凭据只在主进程内存中使用，不写日志、不下发渲染层；AI 不可用时自动退回本地规则分类，功能不中断。

## 主题

默认浅色，设置里可切「深色 / 跟随系统」。实现方式是 CSS 令牌：

- `:root` 定义浅色，`[data-theme="dark"]` 只覆盖颜色令牌，组件样式一份。
- 主进程用 `nativeTheme.themeSource` 同步系统语义，并用 `setTitleBarOverlay` 更新标题栏与窗口按钮颜色。

完整令牌与组件规范见 [`DESIGN.md`](DESIGN.md)。

## 数据位置

- `%APPDATA%\SimpliTools\data.json`：设置、当日快照、分类/翻译缓存、仓库元信息
  （产品改名为「GitHub排行榜」后，主进程用 `app.setPath('userData', ...)` 固定回该目录，升级不会丢配置）
- 清缓存：设置 → 清除缓存（不会清除设置本身）

## 开发

```bash
cd desktop/github-trending
npm install --include=dev
npm start
```

> 本机 `NODE_ENV=production` 时 npm 默认跳过 devDependencies，必须加 `--include=dev`。

## 打包与发版

逐条命令、样例输出与排错见 [`PACKAGING.md`](PACKAGING.md)。最常用四条：

```powershell
cd desktop/github-trending
npm install --include=dev
npm run dist                             # 只出安装包 → release\，不上传
npm version patch --no-git-tag-version   # 发版前必做：版本号不变客户端不会更新
$env:GH_TOKEN = (gh auth token)
npm run publish                          # 构建 + 上传 GitHub Release（自动更新靠它）
```

产物在 `release/`：`GitHubRanking-Setup-<version>.exe`（安装包）、`...exe.blockmap`（差量更新）、
`latest.yml`（版本清单，**必须与 exe 同属一个 Release**）；`win-unpacked/` 是免安装验证目录。

- 产品名 `GitHub排行榜`，默认安装目录 `%LOCALAPPDATA%\Programs\GitHub排行榜`；从旧版 `SimpliTools` 升级建议先卸载。
- 图标 `build/icon.png`（≥ 256×256）同时用于窗口、exe 资源与安装包；electron-builder 自动转 `.ico` 并写入 `FileVersion`。
- 安装包未签名，首次运行会触发 SmartScreen；要消除需 `CSC_LINK` / `CSC_KEY_PASSWORD`。
- 打包时生成 `resources/app-update.yml`（来自 `build.publish`），自动更新依赖它。
- 打包报 `Cannot create symbolic link ... darwin/...libcrypto.dylib`、网络慢要配镜像等，见 `PACKAGING.md` 第 5 节。

## 发布新版本与自动更新

更新链路：`electron-updater` + GitHub Releases（仓库 `Dkui97/SimpliTools`）。客户端读取 `build.publish` 生成的 `app-update.yml`，向 GitHub 查询最新 Release 的 `latest.yml` 并比对版本号。

发版三步（完整样例、手动上传、撤销发版见 [`PACKAGING.md`](PACKAGING.md) 第 2～3 节）：

```powershell
npm version patch --no-git-tag-version   # 1.0.0 → 1.0.1；版本号不变客户端不会更新
$env:GH_TOKEN = (gh auth token)          # 也可换成自己的 token（classic 需 repo）
npm run publish                          # = electron-builder --win nsis --publish always
```

- `--publish always` 会按 `package.json` 的 `version` 建 tag `v1.0.1`、创建 Release，并上传 exe + blockmap + `latest.yml`。
- **三件必须同属一个 Release**，tag 必须等于 `v<version>`，否则客户端检查失败（404 / sha512 错）。
- 本地 `npm run dist` 只出包不上传，已安装的旧版本不会因此更新。

### 客户端行为

| 场景 | 行为 |
| --- | --- |
| 安装版启动 | 6 秒后自动检查一次，之后每 6 小时轮询 |
| 发现新版本 | 弹 toast；设置 → 版本更新里可点「下载更新」 |
| 下载中 | 显示进度条与百分比 |
| 下载完成 | 按钮变「重启并安装」，点击后退出并静默安装；没点安装，下次退出应用也会装 |
| 开发模式 `npm start` | 不检查更新，界面显示「开发模式不检查更新」 |
| 检查失败 | 版本卡片内显示失败原因，同时弹 toast（404 / 网络不可用等） |

### 常见不更新原因

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 一直「已是最新版本」 | `package.json` 没升版本 | `npm version patch` 后重发 |
| `404` | Release 缺 `latest.yml` 或 tag 与版本号不一致 | 重新上传，tag 必须是 `v<version>` |
| 下载完成但不安装 | 装在「所有用户」目录（如 `D:\tools\...`，卸载串带 `/allusers`），普通权限写不进去 | 卸载后重装到当前用户目录 |

更多排错（SmartScreen、符号链接、镜像）见 [`PACKAGING.md`](PACKAGING.md) 第 5 节。

## 目录结构

```
desktop/github-trending/
  electron/
    main.js              主进程：窗口、IPC、抓取、缓存、主题、更新
    preload.js           contextBridge 暴露的受限 API
    updater.js           自动更新（electron-updater + GitHub Releases）
    ai.js                分类/翻译（本地规则 + AI）与连接自检
    ideas.js             想法检索编排（AI 出词 → GitHub 搜索 → 精排）
    idea-github.js       GitHub 搜索与 README 抓取
    idea-filter.js       硬过滤 / 粗排 / 评分规则
    idea-cache.js        想法检索结果缓存
    idea-redact.js       本地脱敏
    taxonomy.mjs         分类体系与本地规则
    workbuddy-auth.mjs   WorkBuddy 登录态与官方接口封装
  renderer/
    index.html           三栏布局 + 设置抽屉
    styles.css           设计令牌（浅色/深色）与组件样式
    app.js               状态、渲染、交互
    assets/icon.png      标题栏品牌图标
    lib/trending.js      Trending HTML 解析
    lib/taxonomy.js      分类标签（渲染用）
  build/icon.png         窗口与安装包图标（electron-builder 自动转 ico）
  scripts/               自检与诊断脚本（idea-selfcheck / idea-pipeline-check / dump-trending）
  DESIGN.md              设计系统
  PACKAGING.md           打包 / 发版 / 自动更新的逐条命令与样例
  WORKBUDDY-INTEGRATION.md  WorkBuddy 接入规格（接口契约 / 错误码 / 最小实现）
```

## 已知限制

- 未签名安装包，首次运行可能触发 SmartScreen 提示。
- 首次在未开启「开发者模式」的 Windows 上打包，可能因 `winCodeSign` 解压符号链接失败而中断，处理方式见 [`PACKAGING.md`](PACKAGING.md) 第 5 节。
- 自动更新依赖 GitHub Release 里的 `latest.yml`，且发版前必须提升 `package.json` 的版本号。
- GitHub 页面结构变化会导致解析不到数据，此时列表会提示「页面结构可能变了」。
- GitHub REST 未带 token，元信息抓取受 60 次/小时限流；已做本地缓存规避。
- WorkBuddy 登录态接入属于非官方用法，客户端升级后接口可能变化，届时可切到手动接口。
