# 运行时

Web、Desktop 和 TUI 共用 [GUI 宿主](../gui/architecture.md)和[会话运行时](../session/README.md)。`pi-agent-core` 提供代理循环，`pi-ai` 处理模型协议与认证，`pi-schema` 负责校验。

## 启动与会话装配

| 入口 | 职责 |
| --- | --- |
| [Web](../../../src/web/) | 解析 `opi-web` 参数，启动和关闭独立 Web 服务。参数见 `opi-web --help`。 |
| [Desktop](../../../src/desktop/) | 管理 Electron 窗口、预加载脚本与后台进程，接收工作区或会话打开请求。 |
| [TUI](../../../src/tui/) | `opi` 使用 pi-tui 全屏渲染，在进程内连接会话宿主，处理键盘和鼠标输入。 |
| [GUI](../../../src/gui/) | 通过 HTTP/WebSocket 或 Electron IPC 在 React 界面与会话宿主之间传递操作和状态。 |
| [Harness](../../../src/harness/) | 创建会话，绑定模型、工具和工作区。各模块职责见[参考文档首页](../README.md)。 |
| [远端 worker](../../../src/remote-worker/) | 通过标准输入输出接收工作区操作，在 SSH 主机或 WSL 发行版中执行。 |

1. [`initialize.ts`](../../../src/harness/runtime/initialize.ts) 初始化进程和配置目录。[`startApplication`](../../../src/harness/runtime/application.ts) 选择工作区并发布首个会话身份，界面可在会话就绪前处理项目信任。
2. `InteractiveSession.open` 和[子代理](../tools/subagent/execution.md)都调用 [`openWorkspaceSession`](../../../src/harness/runtime/open-session.ts)。它检查会话目录与执行端是否匹配，加载[设置](../workspace/configuration.md)、模型和工作区资源，根据当前分支选择模型，创建 `Agent` 和 `WorkspaceSession`。
3. 会话[装配工具和审批](../tools/README.md#注册与执行)，再由 [`SessionBindings`](../../../src/harness/session/observers.ts) 启动 MCP 和工具服务、发现资源并转发事件。交互会话还会接入提醒和外部应用。

## 交互入口

界面通过 `InteractivePresentation` 接收提问、审批、编辑器更新、视图和导出请求。启动期间可通过 `InteractionLifetime` 取消等待。会话就绪后，界面将操作交给 [`InteractiveSession.dispatch`](../../../src/harness/runtime/interactive/session.ts)。

- 按钮直接提交 [`actions.ts`](../../../src/harness/runtime/interactive/actions.ts) 定义的操作。输入框提交原文和附件，[`input.ts`](../../../src/harness/runtime/interactive/input.ts) 检查目录、记录输入历史并组装附件。[命令](commands.md)和按钮可触发同一操作，例如 `/name 示例` 和改名按钮都执行 `rename`。
- 普通消息进入 [`WorkspaceSession.prompt`](../session/README.md#输入与队列)。`!` 和 `!!` 交给工作区的 Bash。子代理从任务直接进入会话，跳过交互命令和用户输入历史。
- [`navigation.ts`](../../../src/harness/runtime/navigation.ts) 处理新建时的偏好继承、分支起点和原文、恢复与导入。会替换当前会话的命令先返回导航请求，调用方释放原会话后再切换当前客户端。

## 工作区与进程

[`HarnessWorkspace`](../../../src/harness/session/workspace.ts) 定义会话需要的工作区能力。[本地](../../../src/harness/runtime/workspace-bindings/local.ts)和[远程](../../../src/harness/runtime/workspace-bindings/remote/session.ts)实现共用 `bindWorkspaceExecution` 和 `workspacePrompt`，分别装配工具与审批、组装提示词。

项目路径使用 `site.cwd(ctx)` 和 `site.paths`。`ctx.cwd` 是会话目录，远程会话的该目录位于宿主。远程客户端把整次工作区操作交给 worker。各工具的执行位置和资源来源见[远程工作区](../workspace/remote.md)。

子代理和 Discord 协调进程共用 [`child/entry.ts`](../../../src/harness/runtime/child/entry.ts) 分流。源码开发时 Bun 运行同目录的 `headless.ts`，单文件程序重启自身。Desktop 复用 `backend.mjs`，子代理运行在 Electron Utility Process 中，协调进程运行在 Electron 的 Node 模式下。子代理通过私有通道接收任务与审批，向父进程报告进度。分发方式见[构建与资源](../development/build.md)。

应用不提供对外 Pi RPC 或 JSON 事件流，也不发现或执行外部扩展。技能和模板作为 Markdown 资源读取。
