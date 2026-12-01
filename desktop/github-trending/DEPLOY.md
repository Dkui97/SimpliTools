# 部署手册（0 → 1 全过程）

从一台**什么都没有的机器**到「本机装好新版 + 以后能自动更新」，按本文件顺序执行即可。
所有命令默认在项目目录执行（Windows）：

```
D:\Dkui\project\LearningProject\SimpliTools\desktop\github-trending
```

> 与 `PACKAGING.md` 的关系：那份是「命令速查 + 输出样例」，这份是**从零开始的完整流水线**（环境 → 跑起来 → 出包 → 装机 → 发版 → 验收 → 回滚）。细节冲突时以本文件为准。

### 终端说明（先看，能省一次报错）

本文件里 **`bat` 代码块是 cmd 语法**，**`powershell` 代码块是 PowerShell 语法**，两者不能混贴。
在 PowerShell 里粘 cmd 命令会报 `if 语句中的"if"后面缺少"("`、`第二个路径段不得为驱动器或 UNC 名称` 这类错——不是你环境坏了，是语法不对。

| 需求 | cmd（`bat` 块） | PowerShell（`powershell` 块） |
| --- | --- | --- |
| 判断存在 | `if exist node_modules\.bin (echo OK)` | `Test-Path .\node_modules\.bin` |
| 通配列目录 | `dir node_modules\.bin\electron-builder* /b` | `Get-ChildItem .\node_modules\.bin\electron-builder*` |
| 设环境变量 | `set GH_TOKEN=ghp_x` | `$env:GH_TOKEN='ghp_x'` |
| 结束进程 | `taskkill /f /im "GitHub排行榜.exe"` | `Get-Process 'GitHub排行榜' -EA 0 \| Stop-Process -Force` |
| 静默安装 | `start /wait "" x.exe /S /D=C:\app` | `Start-Process .\x.exe -ArgumentList '/S','/D=C:\app' -Wait` |
| 删目录 | `rmdir /s /q X` | `Remove-Item .\X -Recurse -Force` |
| 读文件 | `type a.yml` | `Get-Content .\a.yml` |

想沿用 cmd 版：外面套一层 `cmd /c "...."`，例如 `cmd /c "if exist node_modules\.bin (echo OK)"`。

---

## 0. 先看结论：你有三条路，别混着用

| 你的目标 | 走哪节 | 需要 GitHub Release |
| --- | --- | --- |
| 改代码后自己先看效果 | 第 2 节（`npm start`） | 否 |
| 把改的代码装进**本机已装的应用** | 第 3 + 4 节（打包 + 覆盖安装） | 否 |
| 让应用点「检查更新」就能自己升级 | 第 5 节（发 Release） | 是，且仓库必须可被匿名下载 |

**唯一判定规则**：客户端只比版本号。

```
package.json 的 version  →  打进安装包的 app 里
                                     ↓ 对比
GitHub Release 里 latest.yml 的 version
```

代码改一万行但 `version` 还是 `1.0.0`，装着的 `1.0.0` 永远提示「已是最新版本」。这是 90% 的「为什么没更新」的答案。

### 0.1 本机现状快照（2026-12-01 实测，改机器后请重跑第 4.1 节命令核对）

| 项 | 值 |
| --- | --- |
| 已安装版本 | `1.0.0` |
| 安装路径 | `D:\tools\winTools\GitHubRanking\simplitools\GitHub排行榜.exe` |
| 安装范围 | HKLM 注册（安装给**所有用户** → 需要管理员权限） |
| 客户端更新源 | `resources\app-update.yml` → `github / Dkui97 / SimpliTools / releaseType=release` |
| 仓库可见性 | **PRIVATE** |
| 已有 Release | **没有**（一个都没有） |
| 当前现象 | 点「检查更新」→ 404；且版本号相同 → 即使有 Release 也提示「已是最新」 |
| 本地 `release\` | 只有 11-17 打的 `1.0.0` 包（旧代码） |

结论：**第一次部署必须升到 `1.0.1`**，并且是「打包 + 覆盖安装」；想走自动更新还得先把仓库改成 public。

---

## 1. 阶段一：环境准备（新机器从 0）

### 1.1 装 Node.js（20 LTS 及以上）

```bat
node -v
npm -v
```

期望（本机实测）：

```
v24.19.0
11.17.0
```

没有就装 Node 20/22 LTS：<https://nodejs.org/zh-cn/download>（选 Windows Installer x64，装完重开终端）。
Electron 33 内置 Node 20，`node -v` 只要 ≥ 20 都能打包。

### 1.2 装 Git 和 GitHub CLI（gh 可选但强烈建议）

```bat
git --version
gh --version
```

- Git：`winget install --id Git.Git -e`
- GitHub CLI：`winget install --id GitHub.cli -e`，然后 `gh auth login`（选 HTTPS，权限至少勾 `repo`）

### 1.3 拉代码

```bat
git clone https://github.com/Dkui97/SimpliTools.git D:\Dkui\project\LearningProject\SimpliTools
cd /d D:\Dkui\project\LearningProject\SimpliTools\desktop\github-trending
```

已经拉过就只切目录 + 更新：

```bat
cd /d D:\Dkui\project\LearningProject\SimpliTools
git pull
cd desktop\github-trending
```

> 仓库是 **private**：新机器 clone / pull 必须先 `gh auth login`，或用带 token 的 URL / 已缓存的 Git 凭据管理器账号，否则会要求输入账号密码且密码无效（GitHub 已停用密码认证）。

### 1.4 装依赖

```bat
npm install --include=dev
```

`--include=dev` 不能省：`electron`、`electron-builder` 都在 devDependencies，`NODE_ENV=production` 的机器上会被跳过，导致 `npm run dist` 直接失败。

验证（**PowerShell**，本机默认终端）：

```powershell
Test-Path .\node_modules\electron-builder
Get-ChildItem .\node_modules\.bin\electron-builder*
```

期望：`True`，且列出 `electron-builder`、`electron-builder.cmd`、`electron-builder.ps1`。

同一件事的 cmd 写法（只有 `cmd.exe` 里能跑）：

```bat
if exist node_modules\electron-builder (echo OK) else (echo MISSING)
dir /b node_modules\.bin\electron-builder*
```

在 PowerShell 里想跑上面两行，套一层：`cmd /c "if exist node_modules\electron-builder (echo OK) else (echo MISSING)"`。

### 1.5 镜像变量（**可选**，只有下载失败/极慢才设）

这三个全是**开关式环境变量，不设也能用**，它们只在「下载被墙/超时」时才救急。含义：

| 变量 | 谁在用 | 不设会怎样 | 什么时候必须设 |
| --- | --- | --- | --- |
| `ELECTRON_MIRROR` | `npm install` 时 `electron` 的 postinstall（下载 `electron-v33.x-win32-x64.zip`，约 100MB） | 直连 `github.com/electron/electron/releases`，慢或超时 → `npm install` 卡住/失败 | 装依赖时报 `ETIMEDOUT` / `ECONNRESET` / `download.electronjs.org` 相关错误 |
| `ELECTRON_BUILDER_BINARIES_MIRROR` | `npm run dist` 时 electron-builder 下载 `nsis`、`winCodeSign`、`app-builder` | 直连 `github.com/electron-userland/electron-builder-binaries`，失败就没法出包 | 打包时报下载 `*.7z` 失败（不是符号链接那个错） |
| `CSC_IDENTITY_AUTO_DISCOVERY` | electron-builder 自动查找代码签名证书 | 只影响**签名**，找不到证书就跳过，仍能出未签名包 | 日志里出现证书相关的警告/报错，或你明确不做签名时想少点探测 |

**怎么判断你需不需要**——看本机缓存是否已就绪（PowerShell）：

```powershell
Test-Path .\node_modules\electron\dist\electron.exe          # Electron 二进制是否已解压
Get-ChildItem "$env:LOCALAPPDATA\electron\Cache" -Name         # Electron 安装包缓存
Get-ChildItem "$env:LOCALAPPDATA\electron-builder\Cache" -Name # nsis / winCodeSign 缓存
```

判读：

- `True` 且两个缓存目录里有内容（尤其出现 `electron-v33.x-win32-x64.zip`、`nsis-*`、`winCodeSign`）→ **什么都不用设**，直接 `npm run dist`。
- `False` 或目录为空/不存在 → 先不设，直接跑；**只有真的下载失败再回来设**，失败重试时 `npm install` 会自动补下。
- 本机（2026-12-01 实测）：`True`，缓存里有 `electron-v33.4.11-win32-x64.zip`、`nsis-3.0.4.1`、`nsis-resources-3.4.1`、`winCodeSign` → 本节可整段跳过。

真要设（只对当前窗口生效，关掉终端即失效）：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
```

```bat
set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/
set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
set CSC_IDENTITY_AUTO_DISCOVERY=false
```

> 想永久生效别写进系统环境变量（会污染其它项目），需要的话写进当前项目的 `.env.local` 或打包脚本里，或者只在使用的那次会话里设。

---

## 2. 阶段二：本地跑起来（源码模式）

```bat
npm start
```

等价于 `electron .`。期望：窗口打开、列表能出数据。

要点：

- 源码模式 `app.isPackaged === false`，设置面板里版本更新固定显示「开发模式不检查更新」，**这是正常的**，不是坏了。
- 源码模式的改动**不会**影响已安装的 `1.0.0`，两套东西完全独立。
- 数据落盘在 `%APPDATA%\SimpliTools\data.json`（设置、分类/翻译缓存、当日快照都在里面；源码版和安装版共用这一份）。
- 更新缓存目录：`%LOCALAPPDATA%\simplitools-updater`（名字来自 `app-update.yml` 的 `updaterCacheDirName`；下载到一半卡住就删它）。

改完代码先在源码模式确认能用，再进第 3 节打包 —— 装错一次要卸载重装，代价比多跑一次 `npm start` 大。

---

## 3. 阶段三：打包安装包

### 3.1 升版本号（**必做**，否则装机后永远「已是最新」）

```bat
npm version patch --no-git-tag-version
```

期望输出：`v1.0.1`（`1.0.1 → 1.0.2`，`npm version minor` → `1.1.0`，`major` → `2.0.0`）。

`--no-git-tag-version` = 只改 `package.json`，不自动 commit / 不打 tag，工作区有别的改动也能跑。

复核：

```bat
node -p "require('./package.json').version"
```

### 3.2 出包

```bat
npm run dist
```

= `electron-builder --win nsis`，用的是 `package.json` 的 `build` 段：appId `com.simplitools.trending`、产物目录 `release\`、图标 `build/icon.png`、NSIS 安装包（非一键安装、可选目录、建桌面/开始菜单快捷方式）。

期望日志（关键三行）：

```
• building        target=nsis file=release\GitHubRanking-Setup-1.0.1.exe arch=x64
• building block map  blockMapFile=release\GitHubRanking-Setup-1.0.1.exe.blockmap
```

常见失败：

| 报错 | 处理 |
| --- | --- |
| `Cannot create symbolic link ... darwin\...\libcrypto.dylib` | 开 Windows「开发者模式」或管理员终端重跑；或把 `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\*.7z` 解压成同级 `winCodeSign-2.6.0`（删掉 `darwin`/`linux` 目录）后再跑 |
| `Cannot find module 'electron-builder'` | 回 1.4 节 `npm install --include=dev` |
| 下载 `electron-v33.x-win32-x64.zip` 卡住 | 设 1.5 节镜像；或手动把 zip 放进 `%LOCALAPPDATA%\electron\Cache` |

### 3.3 产物说明

```powershell
Get-ChildItem .\release | Select-Object Name, Length, LastWriteTime
```

```bat
dir release
```

| 文件 | 用途 | 能不能少 |
| --- | --- | --- |
| `GitHubRanking-Setup-<版本>.exe` | 安装包，双击即装 | 否 |
| `GitHubRanking-Setup-<版本>.exe.blockmap` | 差量更新（只下变化部分） | 发 Release 时不能少；本地装机可不管 |
| `latest.yml` | 自动更新的版本清单 | 发 Release 时**必须**，缺了客户端 404 |
| `win-unpacked\` | 免安装目录，用来快速验证 UI（无更新能力） | 可删 |

### 3.4 不安装先验证（推荐）

```powershell
Start-Process .\release\win-unpacked\GitHub排行榜.exe
```

```bat
release\win-unpacked\GitHub排行榜.exe
```

界面正常、AI 能连通，再做下一步。这个目录里跑的是**新代码**，只是没有自动更新能力。

---

## 4. 阶段四：装到本机（覆盖安装，本次要的就是这个）

> 你改的是主进程代码（例如 `electron/workbuddy-auth.mjs` 的登录文件选择 / 401 重试），**只有重新打包并安装才会生效**；`release\` 里 11-17 那个 1.0.0 包是旧代码，直接装它等于没改。

### 4.1 先关掉正在运行的实例

PowerShell：

```powershell
Get-Process 'GitHub排行榜' -ErrorAction SilentlyContinue
Get-Process 'GitHub排行榜' -ErrorAction SilentlyContinue | Stop-Process -Force
```

cmd：

```bat
tasklist /fi "imagename eq GitHub排行榜.exe"
taskkill /f /im "GitHub排行榜.exe"
```

不关会文件占用，安装器要么报错要么装完还是旧进程在跑（看着像没更新）。

### 4.2 执行安装

PowerShell：

```powershell
Start-Process .\release\GitHubRanking-Setup-1.0.1.exe
```

cmd：

```bat
release\GitHubRanking-Setup-1.0.1.exe
```

- 当前已装版本是**所有用户**安装（HKLM），所以安装器会请求管理员权限 → 点「是」。
- **安装目录必须和旧版一致**：`D:\tools\winTools\GitHubRanking\simplitools`。NSIS 会记住上一次的目录并预填，但换机器/换包时它会默认落到 `%LOCALAPPDATA%\Programs\GitHub排行榜`，那样会变成**两份并存**，你打开的还是旧的。
- 想静默装（脚本化）：安装包支持 NSIS 参数 `/S` 与 `/D=<目录>`（`/D` 必须放最后、不能加引号）：

```powershell
Start-Process .\release\GitHubRanking-Setup-1.0.1.exe -ArgumentList '/S','/D=D:\tools\winTools\GitHubRanking\simplitools' -Wait
```

```bat
start /wait "" release\GitHubRanking-Setup-1.0.1.exe /S /D=D:\tools\winTools\GitHubRanking\simplitools
```

### 4.3 验证装成了新版本

PowerShell：

```powershell
(Get-Item 'D:\tools\winTools\GitHubRanking\simplitools\GitHub排行榜.exe').VersionInfo.ProductVersion
```

cmd：

```bat
powershell -NoProfile -Command "(Get-Item 'D:\tools\winTools\GitHubRanking\simplitools\GitHub排行榜.exe').VersionInfo.ProductVersion"
```

期望：`1.0.1`。

再看三件事：

1. 打开应用 → 设置 → 版本更新 → 当前版本显示 `v1.0.1`
2. 你改的功能真的生效（例：AI 那栏「重新检测」不再报 401）
3. 设置和缓存还在（`%APPDATA%\SimpliTools\data.json` 不随安装包覆盖）

### 4.4 这一节的局限（务必知道）

当前安装目录在 `D:\tools\...` 且是「所有用户」安装，普通用户**没有写权限**。后果：
`electron-updater` 能检查、能下载，但 `quitAndInstall` 静默覆盖时失败（现象：下载 100% 后什么都没发生）。

两条出路：

- 想继续用自动更新 → 卸载后**按用户**重装（安装器里把目录改成 `%LOCALAPPDATA%\Programs\GitHub排行榜`，或安装时不勾“为所有用户”），本文件第 5 节的自动更新才走得通。
- 继续用 `D:\tools\...` → 每次发版都用 4.2 的步骤手动装一遍，别指望自动更新。

---

## 5. 阶段五：发 Release，让「检查更新」真正可用

### 5.1 先解决仓库可见性（当前是 private）

electron-updater 的 GitHub provider 是**匿名**拉 Release 资产的。仓库 private 时：

- `gh` / 浏览器登录着能看，所以你会以为没问题；
- 客户端没有 token → 拉 `https://github.com/Dkui97/SimpliTools/releases/latest` → **404** → 界面提示「更新源没有找到发布版本（404）」。

两种做法：

**A. 仓库改 public（推荐，一次性）**

GitHub → 仓库 Settings → General → 最下方 Danger Zone → Change repository visibility → Make public。
代价是代码公开；这是分发给别人用的前提。

**B. 保留 private**（只适合自用，且能接受每台机器都配 token）

- `package.json` 的 publish 段加 `"private": true`；
- 每台运行应用的机器都要有 `GH_TOKEN` 环境变量（应用进程能读到），否则还是 404。
- 分发场景不要选这条。

> 只要不改这一条，第 5 节后面所有步骤做完客户端仍然是 404。

### 5.2 拿 Token（只要做 A 方案可以跳过，但 `npm run publish` 上传仍需要）

```bat
for /f "delims=" %i in ('gh auth token') do set "GH_TOKEN=%i"
echo %GH_TOKEN%
```

PowerShell：

```powershell
$env:GH_TOKEN = (gh auth token)
$env:GH_TOKEN.Length
```

没装 gh 就去 GitHub → Settings → Developer settings → Personal access tokens (classic) → 勾 `repo` → 生成后 `set GH_TOKEN=ghp_xxx`（PowerShell 用 `$env:GH_TOKEN='ghp_xxx'`）。
fine-grained token 需要：`Contents: Read and write` + `Metadata: Read`。

> **每次开新终端都要重设**，环境变量只对当前窗口生效。忘了设的典型报错是构建成功、上传失败：
> `⨯ Cannot cleanup: Error: GitHub Personal Access Token is not set, neither programmatically, nor using env "GH_TOKEN"`。
> 这种失败**只发生在上传阶段**，`release\` 里的 exe 是好的，补齐 token 后再跑一次 `npm run publish` 即可，不用删目录重来。
>
> ⚠️ 注意 `release\latest.yml` 是**发布阶段**才生成的：上传失败时它还是**上一次构建的版本号**（例：`latest.yml` 写着 1.0.2，`release\` 里却是 1.0.3）。
> 千万别把这种旧 `latest.yml` 手工传上去——客户端会照着它去找 1.0.2 的 exe，sha512 对不上或直接 404。重跑 `npm run publish` 会重新生成。

### 5.3 发布（这一步才会把包装到 GitHub，顺便让旧版本能更新）

```bat
npm version patch --no-git-tag-version
npm run publish
```

`npm run publish` = `electron-builder --win nsis --publish always`，会：按 `package.json.version` 建 tag `v<version>` → 建 Release → 上传 `exe + blockmap + latest.yml`（`releaseType: release` → 直接发布，不是 draft）。

期望尾段：

```
• publishing      publisher=GithubProvider
• uploaded        file=release\GitHubRanking-Setup-1.0.1.exe.blockmap
• uploaded        file=release\GitHubRanking-Setup-1.0.1.exe
• uploaded        file=release\latest.yml
```

失败看最后一行 `•`：`401/403` = token 权限，`404` = 仓库名/可见性。

### 5.4 校验 Release（少一个资产客户端就废）

```bat
gh release view v1.0.1 --repo Dkui97/SimpliTools --json assets --jq ".assets[].name"
```

期望恰好三行：

```
GitHubRanking-Setup-1.0.1.exe
GitHubRanking-Setup-1.0.1.exe.blockmap
latest.yml
```

核对清单版本号（客户端就是拿它比大小）：

```bat
gh release download v1.0.1 --repo Dkui97/SimpliTools --pattern latest.yml --output - 
```

期望首行 `version: 1.0.1`。

### 5.5 客户端侧怎么触发

| 触发方式 | 说明 |
| --- | --- |
| 重启应用 | 启动 6 秒后自动查一次 |
| 设置 → 版本更新 → 检查更新 | 立即查，失败会显示原因 |
| 放着不管 | 每 6 小时轮询 |

界面流程：`发现新版本 1.0.1` → 点「下载更新」看进度条 → 按钮变「重启并安装」→ 点击后退出并覆盖安装。
不点安装直接退出程序也没关系，`autoInstallOnAppQuit` 会在退出时装（前提是 4.4 的写权限没问题）。

注意：已安装的 `1.0.0` 只认 `1.0.1+`；`latest.yml.version` 等于或小于本地版本一律「已是最新」。

### 5.6 网络受限环境

客户端要能直连 `github.com`、`api.github.com`、`objects.githubusercontent.com`。公司 TLS 拦截环境下应用走 Chromium 网络栈（`net.fetch`），一般跟着系统代理走；连不上就配系统代理，别在代码里写死。

---

## 6. 一键脚本（可选，存成 `deploy.ps1` 放项目根目录）

把下面内容存成 `desktop\github-trending\deploy.ps1`，按需调用。**不会自动执行**，只是省打字。

```powershell
# deploy.ps1 —— 0 到 1 部署辅助脚本
# 用法：
#   .\deploy.ps1 -Mode run                      # 源码跑起来
#   .\deploy.ps1 -Mode build                    # 打本地安装包（不升版本）
#   .\deploy.ps1 -Mode build -Bump patch        # 升版本后打包
#   .\deploy.ps1 -Mode install                  # 关进程 + 覆盖安装到指定目录
#   .\deploy.ps1 -Mode publish -Bump patch      # 升版本 + 打包 + 上传 GitHub Release
param(
  [ValidateSet('run', 'build', 'install', 'publish')]
  [string]$Mode = 'build',
  [ValidateSet('', 'patch', 'minor', 'major')]
  [string]$Bump = '',
  [string]$InstallDir = 'D:\tools\winTools\GitHubRanking\simplitools',
  [switch]$SkipKill
)

$ErrorActionPreference = 'Stop'
Set-Location -Path $PSScriptRoot

function Info($msg) { Write-Host "[deploy] $msg" -ForegroundColor Cyan }
function Need-Cmd($name) {
  if (-not (Get-Command $name -ErrorAction SilentlyContinue)) { throw "缺少命令：$name" }
}

Need-Cmd node
Need-Cmd npm

Info "工作目录：$PWD"
Info "当前版本：$((Get-Content .\package.json -Raw | ConvertFrom-Json).version)"

# 依赖
if (-not (Test-Path .\node_modules\electron-builder)) {
  Info '安装依赖（含 devDependencies）'
  npm install --include=dev
  if ($LASTEXITCODE -ne 0) { throw 'npm install 失败' }
}

if ($Bump) {
  Info "升版本：$Bump"
  npm version $Bump --no-git-tag-version
  if ($LASTEXITCODE -ne 0) { throw 'npm version 失败' }
}

switch ($Mode) {
  'run' {
    Info '启动源码模式'
    npm start
  }
  'build' {
    Info '打包 NSIS'
    npm run dist
    if ($LASTEXITCODE -ne 0) { throw '打包失败' }
    Get-ChildItem .\release -File | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize
  }
  'install' {
    $version = (Get-Content .\package.json -Raw | ConvertFrom-Json).version
    $setup = ".\release\GitHubRanking-Setup-$version.exe"
    if (-not (Test-Path $setup)) { throw "找不到安装包：$setup，先跑 -Mode build" }
    if (-not $SkipKill) {
      Info '结束正在运行的实例'
      Get-Process -Name 'GitHub排行榜' -ErrorAction SilentlyContinue | Stop-Process -Force
      Start-Sleep -Seconds 2
    }
    Info "静默安装到 $InstallDir"
    Start-Process -FilePath $setup -ArgumentList '/S', "/D=$InstallDir" -Wait
    $exe = Join-Path $InstallDir 'GitHub排行榜.exe'
    if (Test-Path $exe) {
      Info "已装版本：$((Get-Item $exe).VersionInfo.ProductVersion)"
    } else {
      Write-Warning "没在 $InstallDir 找到 exe，确认安装目录是否正确（装到别处会变成两份）"
    }
  }
  'publish' {
    if (-not $env:GH_TOKEN) {
      Need-Cmd gh
      Info '从 gh 取 GH_TOKEN'
      $env:GH_TOKEN = (gh auth token)
    }
    if (-not $env:GH_TOKEN) { throw 'GH_TOKEN 为空，发版会 401' }
    Info '打包并发布 Release'
    npm run publish
    if ($LASTEXITCODE -ne 0) { throw '发布失败（看最后一行 • 的错误）' }
    $version = (Get-Content .\package.json -Raw | ConvertFrom-Json).version
    Info "校验 v$version 资产"
    gh release view "v$version" --repo Dkui97/SimpliTools --json assets --jq '.assets[].name'
  }
}
Info '完成'
```

典型用法：

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy.ps1 -Mode build -Bump patch
powershell -ExecutionPolicy Bypass -File .\deploy.ps1 -Mode install
```

---

## 7. 验收清单（每次部署照抄）

- [ ] `node -p "require('./package.json').version"` 是新版本号（不是 1.0.0）
- [ ] `npm run dist` 成功，`release\` 里有本次构建的 `Setup-<新版本>.exe`
- [ ] 先跑 `release\win-unpacked\GitHub排行榜.exe` 确认界面/功能正常
- [ ] 旧实例已退出（`taskkill`），安装目录与旧版一致（`D:\tools\...`）
- [ ] 装完 `ProductVersion` = 新版本号，设置里「当前版本」= `v<新版本>`
- [ ] 本次修复的功能实测通过（例：AI「重新检测」不再 401）
- [ ] 设置/缓存未被清空（`%APPDATA%\SimpliTools\data.json` 仍在）
- [ ] 要走自动更新时：仓库 public、Release 里三资产齐全、`latest.yml.version` = tag = 新版本

---

## 8. 排错对照表

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 装完版本号没变 | 装的还是旧 `Setup.exe`，或 `package.json` 没升版本 | 确认 `release\` 里 exe 的时间戳；`npm version patch` 后重打 |
| 装完打开还是老界面 | 有旧进程没退，或装到了另一个目录（两份并存） | `taskkill /f /im "GitHub排行榜.exe"`，卸载多余那份 |
| 「检查更新」一直「已是最新版本」 | 版本号未升 / Release 里 `latest.yml` 还是旧号 | 重发版本；确认 `latest.yml` 的 `version` |
| 「检查更新」报 404 | 仓库 private（匿名取不到）、无 Release、缺 `latest.yml` | 改 public；补齐三资产 |
| 下载 100% 后没动静 | 安装目录无写权限（所有用户安装，如 `D:\tools\...`） | 改按用户安装，或改用手动覆盖安装 |
| 下载报 sha512 校验失败 | exe 与 `latest.yml` 不是同一次构建 | 删旧资产，一整组重传 |
| `npm run publish` 报 `GitHub Personal Access Token is not set` | 当前窗口没设 `GH_TOKEN`（只影响上传，构建已成功） | `$env:GH_TOKEN = (gh auth token)` 后重跑 |
| `release\latest.yml` 版本号比 exe 旧 | 上传失败导致发布阶段没跑完，`latest.yml` 还是上次的 | 不要手工上传旧 `latest.yml`；重跑 `npm run publish` 重新生成 |
| 打包报符号链接错误 | electron-builder 解压 winCodeSign 需要符号链接权限 | 开发者模式/管理员终端；或手工解压缓存目录 |
| `npm install` 后没有 electron-builder | 跳过了 devDependencies | `npm install --include=dev` |
| 应用内 AI 报 401 但桌面端已登录 | 读了归档的登录文件（`workbuddy-desktop.<时间戳>...info`） | 1.0.1 已修（按 mtime 选文件 + 401 刷新重试）；旧版只能升级 |
| 首次运行被 SmartScreen 拦 | 安装包未签名 | 「更多信息 → 仍要运行」；根治需 `CSC_LINK` / `CSC_KEY_PASSWORD` |

---

## 9. 回滚

```powershell
# 删掉发错的 Release 和 tag
gh release delete v1.0.1 --repo Dkui97/SimpliTools --yes --cleanup-tag

# 版本号改回去（未提交时）
git checkout -- package.json

# 清客户端下载缓存后重试（目录名 = app-update.yml 里的 updaterCacheDirName）
Remove-Item "$env:LOCALAPPDATA\simplitools-updater" -Recurse -Force -ErrorAction SilentlyContinue
```

```bat
gh release delete v1.0.1 --repo Dkui97/SimpliTools --yes --cleanup-tag
git checkout -- package.json
rmdir /s /q "%LOCALAPPDATA%\simplitools-updater"
```

已装到机器的版本回滚 = 重新安装上一版 `Setup.exe`（同样要先退出进程）。注意：客户端只会「向上」更新，删掉 Release 后旧机器不会自动降级。

---

## 10. 附录：速查

**目录 / 文件职责**

| 路径 | 说明 |
| --- | --- |
| `electron/main.js` | 主进程入口、单实例锁、`net.fetch` 注入、IPC、设置在 `%APPDATA%\SimpliTools\data.json` |
| `electron/updater.js` | electron-updater 封装：启动 6s 首查、6h 轮询、下载/安装均由用户确认 |
| `electron/workbuddy-auth.mjs` | WorkBuddy 本机登录态（取 mtime 最新的 `.info`）、401 刷新重试 |
| `renderer/` | 原生 HTML/CSS/ESM 界面，设置面板在 `renderer/index.html` |
| `build/icon.png` | 打包图标（缺了 electron-builder 会退回默认 Electron 图标） |
| `release/` | 打包产物（不入库） |
| `PACKAGING.md` | 命令速查 + 输出样例 |
| `WORKBUDDY-INTEGRATION.md` | AI 接入技术规格 |

**关键环境变量**

| 变量 | 用途 |
| --- | --- |
| `GH_TOKEN` / `GITHUB_TOKEN` | `npm run publish` 上传 Release 的凭证 |
| `ELECTRON_MIRROR` | Electron 二进制下载镜像 |
| `ELECTRON_BUILDER_BINARIES_MIRROR` | electron-builder 依赖（nsis/winCodeSign）镜像 |
| `CSC_IDENTITY_AUTO_DISCOVERY=false` | 没有签名证书时避免查找导致报错 |
| `CSC_LINK` / `CSC_KEY_PASSWORD` | 代码签名证书（消除 SmartScreen 警告） |

**版本号 → 交付物映射**

| 动作 | 命令 | 产出 |
| --- | --- | --- |
| 源码调试 | `npm start` | 无（不打包） |
| 本地安装包 | `npm run dist` | `release\GitHubRanking-Setup-<ver>.exe` 等 |
| 发版（自动更新生效） | `npm run publish` | GitHub Release + 三资产 |
