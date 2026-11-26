# Scripts · 脚本

放不需要安装、直接用命令行运行的小工具。每个工具一个文件夹，自带 `README.md`。

```
scripts/
  <tool-name>/
    README.md        用途、依赖、示例命令（必需）
    <entry>.mjs      入口脚本
```

## 约定

- 用 Node 原生能力优先，不引入打包器；单文件能跑完就不拆目录。
- 入口统一 `.mjs`；浏览器用户脚本（ScriptCat）入口为 `<name>.user.js`，配置写在脚本顶部常量里。
- 涉及本机凭据的脚本必须：不回显 token、不写日志、只监听 `127.0.0.1`。
- 每个脚本的 README 必须包含一条可复制运行的示例命令。

## 现有工具

| 工具 | 说明 |
| --- | --- |
| [web-proxy-jump](web-proxy-jump) | ScriptCat 用户脚本：把 YouTube 等外站链接改写成自备网页代理网关地址打开 |

原 WorkBuddy 桥接脚本已移除——桌面版直接从主进程读取桌面端登录态，不再需要额外的常驻进程。
