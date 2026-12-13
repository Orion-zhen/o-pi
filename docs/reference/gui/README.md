# GUI

[Web](../web.md) 和 [Desktop](../desktop.md) 共用 [React 界面](../../../src/gui/frontend/)和 [GUI 后端](../../../src/gui/backend/)。日常操作见 [GUI 使用指南](../../guides/gui.md)。

| 文档 | 查阅内容 |
| --- | --- |
| [架构](architecture.md) | 连接与增量同步、前端状态、配置编辑器、模块依赖 |
| [设计规范](design.md) | 配色、布局、控件与动效 |
| [配置](configuration.md) | 外观、字体、材质、发送方式与宿主设置 |
| [会话](sessions.md) | 消息展示、队列、分支、导入导出与多客户端 |
| [工作区与文件](workspace.md) | 目录、Git、文本、图片和 PDF 预览 |
| [诊断](diagnostics.md) | 页面异常和桌面时间线 |

[交互宿主](../host/README.md)负责[历史与搜索](../host/history.md)、[实例回收](../host/README.md#实例回收)和[存储管理](../host/storage.md)。设置中的[模型](../harness/models/README.md)、[MCP](../harness/tools/mcp.md)和[模块配置](../harness/configuration.md)由运行时加载。
