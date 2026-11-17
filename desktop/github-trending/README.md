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
- **详情**：点任意卡片，右侧显示今日新增、总星标、Fork、语言、创建时间、最近推送，可「在浏览器打开」或「复制链接」。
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

设置 → 模型服务，二选一：

| 模式 | 行为 |
| --- | --- |
| WorkBuddy（默认） | 读取本机 WorkBuddy 桌面端登录文件 `%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\*.info`，用其 accessToken 调官方 OpenAI 兼容接口；token 临期用 refreshToken 刷新并原子回写。**不需要再启动桥接进程** |
| 手动接口 | 填任意 OpenAI 兼容地址 / 模型名 / API Key，适合 Ollama、LM Studio、自建网关 |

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

## 打包

```bash
cd desktop/github-trending
npm install --include=dev
npm run dist            # 等价于 electron-builder --win nsis
```

产物在 `release/`：

| 文件 | 用途 |
| --- | --- |
| `GitHubRanking-Setup-<version>.exe` | NSIS 安装包，用户安装的就是它 |
| `win-unpacked/GitHub排行榜.exe` | 免安装直接运行，便于本地验证 |
| `latest.yml` | 自动更新的版本清单；配置了 `build.publish` 后每次构建都会生成（本地 `dist` 也会生成，但不代表已上传） |

说明：

- 产品名是 `GitHub排行榜`（`package.json` 的 `productName` / `build.productName` / `nsis.shortcutName`），安装后开始菜单、桌面快捷方式与「应用和功能」里都显示这个名字，安装目录为 `%LOCALAPPDATA%\Programs\GitHub排行榜`。
- 从旧版 `SimpliTools` 升级时，因为安装目录名称变了，建议先手动卸载旧版再装新版。
- 图标：`build/icon.png`（≥ 256×256）同时用于窗口图标、exe 资源图标与安装包图标，electron-builder 会自动转成多尺寸 `.ico` 并写入 exe（`FileVersion` / `ProductName` 也一并写入）。
- 若打包报 `Cannot create symbolic link ... darwin/...libcrypto.dylib`：electron-builder 解压 `winCodeSign` 需要符号链接权限。开启 Windows「开发者模式」或用管理员终端重试即可；也可手动把 `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\*.7z` 解压到同目录下的 `winCodeSign-2.6.0`（排除 `darwin` / `linux`）。本机缓存已处理好。
- 安装包未签名，首次运行会触发 SmartScreen 提示；要消除需配置代码签名证书（`CSC_LINK` / `CSC_KEY_PASSWORD`）。
- 打包时会顺带生成 `resources/app-update.yml`（内容来自 `build.publish`），自动更新依赖它。

网络受限时先设置镜像：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
```

## 发布新版本与自动更新

更新链路：`electron-updater` + GitHub Releases（仓库 `Dkui97/SimpliTools`）。客户端读取 `build.publish` 生成的 `app-update.yml`，向 GitHub 查询最新 Release 的 `latest.yml` 并比对版本号。

### 发版流程

```powershell
cd desktop/github-trending

npm version patch --no-git-tag-version   # 1.0.0 → 1.0.1；版本号不变客户端不会更新
$env:GH_TOKEN = "<你的 GitHub Token>"
npm run publish                         # = electron-builder --win nsis --publish always
```

- 工作区有未提交改动时，`npm version` 默认会因 git 不干净而中止，所以这里加 `--no-git-tag-version`（只改 `package.json`）。tag 与 Release 由 `--publish always` 按该版本自动创建。
- `npm run publish` 会构建、生成 `latest.yml`、创建（或复用）对应 tag 的 GitHub Release，并上传安装包与清单。
- Token 权限：classic token 勾选 `repo`；fine-grained token 需要 `Contents: Read and write`。
- 也可以 `npm run dist` 本地出包后手动上传，但 **`GitHubRanking-Setup-x.y.z.exe` 和 `latest.yml` 必须一起传到同一个 Release**，缺一个客户端就检查失败。
- Release 的 tag 必须与 `package.json` 的 `version` 一致（`npm version` 会自动打 tag，`--publish always` 也会按该版本建 Release）。

### 客户端行为

| 场景 | 行为 |
| --- | --- |
| 安装版启动 | 6 秒后自动检查一次，之后每 6 小时轮询 |
| 发现新版本 | 弹 toast；设置 → 版本更新里可点「下载更新」 |
| 下载中 | 显示进度条与百分比 |
| 下载完成 | 按钮变「重启并安装」，点击后退出并静默安装 |
| 开发模式 `npm start` | 不检查更新，界面显示「开发模式不检查更新」 |
| 检查失败 | 版本卡片内显示失败原因，同时弹 toast（404 / 网络不可用等） |

### 验证与排错

1. 装一个旧版本（如 1.0.0），发布 1.0.1 后重启旧版本，等 6 秒或点「检查更新」。
2. 看到「发现新版本 1.0.1」→ 下载 → 重启并安装，版本号应变为 1.0.1。
3. 常见错误：
   - `404`：Release 缺少 `latest.yml`，或 tag/版本号不一致；
   - `网络不可用`：代理或企业网络拦截，electron-updater 走系统代理；
   - 一直「已是最新版本」：`package.json` 没升版本，或 Release 不是 latest（更早的 Release 时间戳更大）。
4. 下载完成但没安装：`autoInstallOnAppQuit` 已开启，正常退出应用时也会安装。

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
```

## 已知限制

- 未签名安装包，首次运行可能触发 SmartScreen 提示。
- 首次在未开启「开发者模式」的 Windows 上打包，可能因 `winCodeSign` 解压符号链接失败而中断，处理方式见「打包」一节。
- 自动更新依赖 GitHub Release 里的 `latest.yml`，且发版前必须提升 `package.json` 的版本号。
- GitHub 页面结构变化会导致解析不到数据，此时列表会提示「页面结构可能变了」。
- GitHub REST 未带 token，元信息抓取受 60 次/小时限流；已做本地缓存规避。
- WorkBuddy 登录态接入属于非官方用法，客户端升级后接口可能变化，届时可切到手动接口。
