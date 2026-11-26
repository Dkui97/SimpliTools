# Desktop · 桌面程序

放打包成可双击安装的桌面应用。每个工具一个同名文件夹，文件夹内自带 `README.md` 说明技术与使用。

```
desktop/
  <tool-name>/
    README.md        技术与使用说明（必需）
    package.json     独立依赖与打包配置
    electron/        主进程
    renderer/        界面
    release/         打包产物（不入库）
```

## 现有工具

| 工具 | 说明 |
| --- | --- |
| [github-trending](github-trending) | GitHub 每日/每周/每月趋势，分类整理 + 中文简述 |
| [lumimo-taobao-image](lumimo-taobao-image) | LUMIMO · 露米杂货铺 淘宝图片模板生成器，批量套版主图/详情图 |

## 新增工具约定

- 文件夹名用小写连字符（如 `image-compress`）。
- 必须有自己的 `README.md`，写清「解决什么问题 / 怎么使用 / 技术选型 / 已知限制」。
- 技术栈统一 Electron + electron-builder，产物输出到自身 `release/`，安装包名 `SimpliTools-Setup-<version>.exe`。
- 工具之间不共享运行时依赖，各自 `npm install`。
- 主题与视觉沿用 [`github-trending/DESIGN.md`](github-trending/DESIGN.md) 的令牌体系。
