# 打包与发版

本文只讲命令：本地怎么出包、怎么发版、怎么让**已经装在机器上的旧版本自己更新**。
下面所有命令都在 `desktop/github-trending` 目录执行（PowerShell；cmd 差异单独标出）。

```powershell
cd D:\Dkui\project\LearningProject\SimpliTools\desktop\github-trending
```

> 自动更新的原理：客户端（electron-updater）读安装目录里的 `resources\app-update.yml`
> → 到 GitHub 查 `Dkui97/SimpliTools` 最新 Release 的 `latest.yml`
> → 对比 `version` 与本地 `app.getVersion()`。
> 所以**发版必须满足**：版本号 > 本地版本、`latest.yml` 和 `Setup.exe` 在同一个 Release 里。

---

## 0. 前置检查

### 0.1 Node 与依赖

```powershell
node -v
npm -v
```

样例输出：

```
v24.19.0
10.9.2
```

打包依赖必须装全（本机 `NODE_ENV=production` 时 npm 会跳过 devDependencies）：

```powershell
npm install --include=dev
Test-Path .\node_modules\electron-builder
```

样例输出：

```
True
```

### 0.2 GitHub 登录态

```powershell
gh auth status
```

样例输出（关键看 `repo` 权限）：

```
github.com
  ✓ Logged in to github.com account Dkui97 (keyring)
  - Active account: true
  - Git operations protocol: https
  - Token: gho_************************************
  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'
```

没登录就 `gh auth login`；不能用 gh 时用 classic token 勾 `repo`，或 fine-grained token 勾 `Contents: Read and write`。

### 0.3 确认发版目标仓库

```powershell
(Get-Content .\package.json -Raw | ConvertFrom-Json).build.publish | Format-List
```

样例输出：

```
provider    : github
owner       : Dkui97
repo        : SimpliTools
releaseType : release
```

### 0.4 看现有 Release（决定该发哪个版本）

```powershell
gh release list --repo Dkui97/SimpliTools
```

输出为空 = **一个 Release 都没有**。这种情况下，机器上装着的 1.0.0 点「检查更新」只会得到 404，所以第一次发版必须是 `1.0.1` 或更高。

### 0.5 确认本机安装版本与更新源

```powershell
# 安装位置（这台机器装了「所有用户」，所以不在 LOCALAPPDATA）
(Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*' |
  Where-Object DisplayName -like '*排行榜*') | Select-Object DisplayName, UninstallString

# 客户端实际使用的更新源
Get-Content 'D:\tools\winTools\GitHubRanking\simplitools\resources\app-update.yml'
```

样例输出：

```
owner: Dkui97
repo: SimpliTools
provider: github
releaseType: release
updaterCacheDirName: simplitools-updater
```

默认安装位置是 `%LOCALAPPDATA%\Programs\GitHub排行榜`，改动过安装目录就按上面 `UninstallString` 的实际路径找。

---

## 1. 本地打包（只出安装包，不发布）

```powershell
npm run dist
```

等价于 `electron-builder --win nsis`。

样例输出：

```
> simplitools@1.0.1 dist
> electron-builder --win nsis

  • electron-builder  version=25.1.8  os=10.0.26100
  • loaded configuration file=package.json ("build" field)
  • building        target=nsis file=release\GitHubRanking-Setup-1.0.1.exe arch=x64
  • building block map  blockMapFile=release\GitHubRanking-Setup-1.0.1.exe.blockmap
```

看产物：

```powershell
Get-ChildItem .\release | Select-Object Name, Length, LastWriteTime
```

样例输出：

```
Name                                      Length LastWriteTime
----                                      ------ -------------
GitHubRanking-Setup-1.0.1.exe           82319432 2026/11/19 15:02:11
GitHubRanking-Setup-1.0.1.exe.blockmap    102934 2026/11/19 15:02:11
latest.yml                                  359 2  026/11/19 15:02:11
win-unpacked                                    2026/11/19 15:01:40
builder-debug.yml                           12345 2026/11/19 15:02:12
```

| 文件 | 用途 |
| --- | --- |
| `GitHubRanking-Setup-<版本>.exe` | 安装包，双击就能装 |
| `...exe.blockmap` | 差量更新，缺了只能整包下载 |
| `latest.yml` | 自动更新的版本清单，**必须和 exe 一起上传** |
| `win-unpacked\` | 免安装目录，快速验证界面（但没有更新能力） |

注意：本地 `dist` 只是出包，**不会上传**，机器上的旧版本不会因此更新。要更新必须走第 2 节。

---

## 2. 发版（让已安装的旧版本自动更新）

### 2.1 升版本号

```powershell
npm version patch --no-git-tag-version
```

样例输出：

```
v1.0.1
```

复核：

```powershell
(Get-Content .\package.json -Raw | ConvertFrom-Json).version
```

样例输出：

```
1.0.1
```

可选档位：`npm version minor`（1.0.1 → 1.1.0）、`npm version major`（1.1.0 → 2.0.0）。
`--no-git-tag-version` 表示只改 `package.json`，不提交、不打 tag（工作区有别的改动时也能跑）。

> 版本号没变 = 客户端判定「已是最新」，这是最常见的不更新原因。

### 2.2 准备 Token

有 gh 登录态时直接复用（推荐）：

```powershell
$env:GH_TOKEN = (gh auth token)
```

确认非空：

```powershell
$env:GH_TOKEN.Length
```

样例输出：

```
40
```

cmd 写法：

```bat
for /f "delims=" %i in ('gh auth token') do set "GH_TOKEN=%i"
echo %GH_TOKEN%
```

也可以显式指定：

```powershell
$env:GH_TOKEN = "ghp_xxxxxxxxxxxxxxxx"
```

### 2.3 构建并上传

```powershell
npm run publish
```

样例输出：

```
> simplitools@1.0.1 publish
> electron-builder --win nsis --publish always

  • electron-builder  version=25.1.8  os=10.0.26100
  • loaded configuration file=package.json ("build" field)
  • building        target=nsis file=release\GitHubRanking-Setup-1.0.1.exe arch=x64
  • building block map  blockMapFile=release\GitHubRanking-Setup-1.0.1.exe.blockmap
  • publishing      publisher=GithubProvider
  • uploaded        file=release\GitHubRanking-Setup-1.0.1.exe.blockmap (102.9 KB)
  • uploaded        file=release\GitHubRanking-Setup-1.0.1.exe (78.5 MB)
  • uploaded        file=release\latest.yml (359 B)
```

`--publish always` 会按 `package.json` 的 `version` 建 tag `v1.0.1`、创建 Release、上传上面三个文件。
失败时先看最后一个 `•` 行：`401/403` 是 token 权限，`404` 是仓库名或权限不对。

### 2.4 校验 Release

```powershell
gh release view v1.0.1 --repo Dkui97/SimpliTools
```

样例输出：

```
title:      v1.0.1
tag:        v1.0.1
draft:      false
prerelease: false
assets:
  GitHubRanking-Setup-1.0.1.exe
  GitHubRanking-Setup-1.0.1.exe.blockmap
  latest.yml
```

只要资产名（一行一个）：

```powershell
gh release view v1.0.1 --repo Dkui97/SimpliTools --json assets --jq '.assets[].name'
```

样例输出：

```
GitHubRanking-Setup-1.0.1.exe
GitHubRanking-Setup-1.0.1.exe.blockmap
latest.yml
```

核对服务端清单版本号（客户端就是拿这个比大小的）：

```powershell
gh release download v1.0.1 --repo Dkui97/SimpliTools --pattern latest.yml --output - | Select-Object -First 1
```

样例输出：

```
version: 1.0.1
```

**三个资产少任何一个 → 客户端检查失败**（404 或 sha512 校验错）。

### 2.5 （可选）补 Release 说明

```powershell
gh release edit v1.0.1 --repo Dkui97/SimpliTools --notes "详情面板改版：AI 概述可折叠、内容内滚动"
```

---

## 3. 不打包直接发的替代流程（手动上传）

公司网络挡住 `--publish` 时可用：本地出包后用 gh 上传，但**版本号、exe、latest.yml 必须一致**。

```powershell
# 1) 升版本并出包
npm version patch --no-git-tag-version
npm run dist

# 2) 建 Release 并上传三个文件
gh release create v1.0.1 --repo Dkui97/SimpliTools `
  --title "v1.0.1" `
  --notes "详情面板改版：AI 概述可折叠、内容内滚动" `
  .\release\GitHubRanking-Setup-1.0.1.exe `
  .\release\GitHubRanking-Setup-1.0.1.exe.blockmap `
  .\release\latest.yml
```

样例输出：

```
https://github.com/Dkui97/SimpliTools/releases/tag/v1.0.1
```

Release 已存在时改用上传：

```powershell
gh release upload v1.0.1 --repo Dkui97/SimpliTools --clobber `
  .\release\GitHubRanking-Setup-1.0.1.exe `
  .\release\GitHubRanking-Setup-1.0.1.exe.blockmap `
  .\release\latest.yml
```

---

## 4. 客户端怎么拿到更新

装的是 1.0.0，发完 1.0.1 后：

| 触发方式 | 说明 |
| --- | --- |
| 重启应用 | 启动 6 秒后自动检查一次 |
| 设置 → 版本更新 → 检查更新 | 立即触发，能看到失败原因 |
| 放着不管 | 每 6 小时轮询一次 |

界面上会依次出现：`发现新版本 1.0.1` → 点「下载更新」看进度条 → 按钮变「重启并安装」→ 点击后退出并安装。
没点安装直接关程序，下次启动时也会装（`autoInstallOnAppQuit`）。

验证装成了新版本：

```powershell
(Get-Item 'D:\tools\winTools\GitHubRanking\simplitools\GitHub排行榜.exe').VersionInfo.ProductVersion
```

样例输出：

```
1.0.1
```

开发模式（`npm start`）永远不检查更新，界面显示「开发模式不检查更新」，属正常。

---

## 5. 排错

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 一直「已是最新版本」 | `package.json` 没升版本，或 Release 不是 latest | `npm version patch` 后重发；确认 `latest.yml` 里 `version` 是新的 |
| 检查更新报 `404` | Release 缺 `latest.yml`，或 tag 与版本号不一致 | 重新上传 `latest.yml`；tag 必须是 `v<version>` |
| 报 `sha512` / 下载后不安装 | exe 与 `latest.yml` 不是同一次构建的 | 删掉 Release 里旧资产，`npm run dist` 重新出包后整组重传 |
| 下载完成但更新失败、无提示 | 安装目录是「所有用户」模式（本机在 `D:\tools\...`，卸载串带 `/allusers`），普通权限写不进去 | 卸载后重装，不勾「为所有用户安装」，装到 `%LOCALAPPDATA%\Programs` 即可无感更新 |
| 报「网络不可用」 | 代理/企业网络拦截 | 给应用配系统代理；或确认能直连 `github.com` 与 `objects.githubusercontent.com` |
| 首次运行被 SmartScreen 拦 | 安装包未签名 | 点「更多信息 → 仍要运行」；根治需代码签名证书（`CSC_LINK` / `CSC_KEY_PASSWORD`） |
| 打包报 `Cannot create symbolic link ... darwin/...libcrypto.dylib` | electron-builder 解压 `winCodeSign` 需要符号链接权限 | 开 Windows「开发者模式」或以管理员终端重试；或把 `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign\*.7z` 解到同级 `winCodeSign-2.6.0`（排除 `darwin`/`linux`） |
| 下载依赖很慢 | 网络受限 | 见下方镜像设置 |

网络受限时的镜像（打包前执行一次）：

```powershell
$env:ELECTRON_MIRROR='https://npmmirror.com/mirrors/electron/'
$env:ELECTRON_BUILDER_BINARIES_MIRROR='https://npmmirror.com/mirrors/electron-builder-binaries/'
$env:CSC_IDENTITY_AUTO_DISCOVERY='false'
npm run dist
```

---

## 6. 撤销一次发版

```powershell
# 删 Release 和对应 tag
gh release delete v1.0.1 --repo Dkui97/SimpliTools --yes --cleanup-tag

# 版本号改回去（package.json 还没提交时）
git checkout -- package.json
```

客户端下载到一半的缓存：删 `%APPDATA%\simplitools-updater`（`updaterCacheDirName` 决定）再重试。

---

## 7. 发版前检查清单

1. `npm version patch --no-git-tag-version` 执行过，`package.json` 的 `version` 已是新号
2. `npm run dist` 能成功出包（先本地装一次，确认界面没问题）
3. `$env:GH_TOKEN` 非空且具备 `repo`（或 `Contents: Read and write`）
4. `gh release view v<新版本>` 能看到 **exe + blockmap + latest.yml** 三个资产
5. `latest.yml` 的 `version` 与 tag 一致，再重启旧版本验证「发现新版本」
