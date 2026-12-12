# GUI

Desktop 和 Web 共用 React 界面与会话宿主。日常操作见 [GUI 使用指南](../../guides/gui.md)，启动与访问见[安装](../../guides/getting-started.md)和[远程访问](../../guides/remote-access.md)。

## 专题

| 文档 | 内容 |
| --- | --- |
| [配置](configuration.md) | 外观、字体、材质、发送方式和宿主设置 |
| [会话](sessions.md) | 消息、队列、分支、多客户端和实例回收 |
| [工作区与文件](workspace.md) | 目录、Git、文本、图片和 PDF 预览 |
| [存储管理](storage.md) | 扫描、保护范围与删除 |
| [架构](architecture.md) | 运行时、宿主、连接与前端目录 |
| [设计规范](design.md) | 配色、布局、控件和动效 |
| [诊断](diagnostics.md) | 页面异常和桌面时间线 |

模型与 MCP 的设置分别见[模型](../models/README.md)和 [MCP](../mcp/README.md)。通用模块设置沿用[配置分层](../runtime/configuration.md)。

## opi 更新日志

宿主每次启动最多查询一次 GitHub 上 opi 默认分支的 `package.json`，有更高版本时显示通知。设置 `PI_OFFLINE` 或 `PI_SKIP_VERSION_CHECK` 可跳过联网检查。升级后首次以空会话启动时，通知显示已安装的版本。点击「详情」可展开随包 `CHANGELOG.md` 中的新增条目。

GUI 用 `settings.json.lastChangelogVersion` 记录已读版本。首次使用只记录当前版本，升级通知实际展示后才更新记录。
