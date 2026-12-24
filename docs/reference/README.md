# 参考文档

[命令索引](host/commands.md) · [配置分层](harness/configuration.md) · [模型与认证](harness/models/configuration.md) · [工具选择](harness/tools/README.md#工具选择) · [用户指南](../README.md#用户使用指南)

## 模块导航

Web 和 Desktop 共用 GUI。GUI 与 TUI 复用客户端逻辑，按同一套协议访问宿主。宿主把请求送到目标会话，代理运行时负责调用模型和工具。使用 SSH 或 WSL 时，代理循环仍在宿主运行，远端 worker 负责操作项目。

| 模块 | 查阅内容 | 源码 |
| --- | --- | --- |
| [Web](web.md) | 服务启动、HTTP 接口、WebSocket 与重连 | [`web/`](../../src/web/) |
| [Desktop](desktop.md) | Electron 窗口、进程通信、系统打开请求与退出 | [`desktop/`](../../src/desktop/) |
| [Android](android.md) | 本机引擎、工作区与系统集成 | [`android/`](../../android/)、[`src/android/`](../../src/android/) |
| [GUI](gui/README.md) | [界面架构](gui/architecture.md)、[设计规范](gui/design.md)、[会话](gui/sessions.md)、[工作区与文件](gui/workspace.md) | [`gui/`](../../src/gui/) |
| [TUI](tui.md) | 终端输入、侧栏和终端特有命令 | [`tui/`](../../src/tui/) |
| [客户端共享逻辑](client.md) | 草稿、会话列表、消息分组、会话树和模型选择 | [`client/`](../../src/client/) |
| [客户端协议](protocol.md) | 操作、查询、订阅、快照与流式事件 | [`protocol/`](../../src/protocol/) |
| [交互宿主](host/README.md) | 会话加载与回收、[命令](host/commands.md)、[历史与搜索](host/history.md)、[存储管理](host/storage.md) | [`host/`](../../src/host/) |
| [代理运行时](harness/README.md) | [会话](harness/session.md)、[系统提示词](harness/context/system-prompt.md)、[模型](harness/models/README.md)、[工具](harness/tools/README.md)、工作区与集成 | [`harness/`](../../src/harness/) |
| [远程工作区](remote-worker.md) | SSH 与 WSL 连接、执行位置、配置来源和会话目录 | [`remote-worker/`](../../src/remote-worker/) |

## 开发与维护

[构建与资源](development/build.md) · [Android 构建与安装](development/build-android.md) · [测试](development/testing.md) · [性能基准](development/benchmark.md) · [Pi 上游跟进与兼容性验证](development/upstream.md)
