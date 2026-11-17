# SimpliTools

个人工具集。按**交付形态**分两层：能双击安装的桌面程序放 `desktop/`，命令行脚本放 `scripts/`；形态下面再按工具名分文件夹，每个工具自带一份 README 说明技术与使用。

```
SimpliTools/
  README.md              总体概述（本文件）
  desktop/               桌面程序（Electron + 安装包）
    <tool-name>/         单个工具，自带 README.md
  scripts/               命令行脚本
    <tool-name>/         单个工具，自带 README.md
```

## 工具清单

| 形态 | 工具 | 解决的问题 |
| --- | --- | --- |
| 桌面程序 | [GitHub Trending](desktop/github-trending) | 每天刷 GitHub 趋势要开浏览器、翻长页面、读英文；这个程序一次看完，并自动分类、翻译成中文 |

## 最近新增

- **GitHub Trending 桌面版**：Electron 应用，双击 `release/SimpliTools-Setup-1.0.0.exe` 安装，不再依赖浏览器插件
- **分类与中文简述**：本地关键词规则先分类，规则覆盖不到的交给 AI；默认复用本机 WorkBuddy 登录态，也支持任意 OpenAI 兼容接口
- **主题**：默认浅色，可切深色 / 跟随系统
- **架构收敛**：移除旧浏览器扩展与本地桥接脚本，只保留桌面程序一种形态

## 约定

- **形态优先**：先分 `desktop/` 与 `scripts/`，再分工具名，工具代码放在自己的文件夹里。
- **每个工具一份 README**：写清「解决什么问题 / 怎么用 / 技术选型 / 已知限制」。
- **独立构建**：工具之间不共享运行时依赖，各自安装、各自打包、各自发布。
- **视觉统一**：桌面程序沿用 [`desktop/github-trending/DESIGN.md`](desktop/github-trending/DESIGN.md) 的设计令牌（浅色默认 + 深色覆盖）。
