# 代理运行时

[`src/harness/`](../../../src/harness/) 为[交互宿主](../host/README.md)和[子代理](tools/subagent.md)创建工作区会话。`pi-agent-core` 运行代理循环，`pi-ai` 处理模型协议与认证，`pi-schema` 校验配置等输入。

## 专题

| 主题 | 参考 | 源码 |
| --- | --- | --- |
| 运行时 | [会话装配](#会话装配)、[工作区与进程](#工作区与进程) | [`runtime/`](../../../src/harness/runtime/) |
| 配置 | [配置分层](configuration.md)、[项目信任](configuration.md#项目信任) | [`config/`](../../../src/harness/config/) |
| 会话 | [输入与队列](session.md)、[请求与历史回放](session.md#请求与历史回放)、[压缩与重试](session.md#压缩与重试)、[自动标题](session.md#自动标题) | [`session/`](../../../src/harness/session/) |
| 上下文 | [系统提示词](context/system-prompt.md)、[技能](context/skills.md)、[模板](context/templates.md)、[词元估算](context/token-counter.md)、[裁剪](context/prune.md) | [`context/`](../../../src/harness/context/) |
| 模型 | [选择与请求档位](models/README.md)、[配置与认证](models/configuration.md)、[思考等级](models/thinking.md)、[请求体](models/payload.md)、[套餐用量与余额](models/usage.md) | [`models/`](../../../src/harness/models/) |
| 工具 | [工具选择与注册](tools/README.md)、[文件](tools/files/README.md)、[Shell](tools/shell.md)、[网页](tools/web.md)、[子代理](tools/subagent.md)、[MCP](tools/mcp.md)、[Codemode](tools/codemode.md)、[审批](tools/approval.md) | [`tools/`](../../../src/harness/tools/) |
| 工作区 | [路径与访问](workspace/paths.md)、[忽略规则](workspace/ignore.md)、[LSP](workspace/lsp.md)、[远程工作区](../remote-worker.md) | [`workspace/`](../../../src/harness/workspace/) |
| 平台 | [存储路径与清理](../host/storage.md)、[HEIC 解码](heic.md) | [`platform/`](../../../src/harness/platform/) |
| 统计与遥测 | [会话用量与缓存保温](stats.md)、[工具调用与报告](telemetry.md) | [`observability/`](../../../src/harness/observability/) |
| 集成 | [消息通知](integrations/notifications.md)、[Discord Presence](integrations/discord-presence.md)、[o-pet](integrations/o-pet.md) | [`integrations/`](../../../src/harness/integrations/) |

## 会话装配

1. 应用入口调用 [`initializeApplication`](../../../src/harness/runtime/initialize.ts) 初始化进程环境。交互会话由宿主选择工作区，子代理从委派任务取得工作区。
2. 两者都调用 [`openWorkspaceSession`](../../../src/harness/runtime/open-session.ts)。它检查会话目录与执行端是否匹配，加载配置和模型，从当前分支恢复消息、模型与思考等级，创建 `Agent` 和 `WorkspaceSession`。
3. 运行时通过 `start` 恢复[工具选择](tools/README.md#工具选择)，启动 MCP 和工具服务，加载会话资源。[`SessionBindings`](../../../src/harness/session/observers.ts) 转发事件。只有交互会话接入提醒、Discord 和 o-pet。

## 工作区与进程

[`HarnessWorkspace`](../../../src/harness/session/workspace.ts) 定义会话需要的工作区能力。[本地](../../../src/harness/runtime/workspace-bindings/local.ts)和[远程](../../../src/harness/runtime/workspace-bindings/remote/session.ts)实现共用 `bindWorkspaceExecution` 和 `workspacePrompt`，分别装配工具与审批、组装提示词。访问项目文件用 `site.cwd(ctx)` 和 `site.paths`。远程会话的 `ctx.cwd` 指向[宿主会话目录](../remote-worker.md#会话与输入路径)。

子代理和 Discord 协调进程由 [`child/entry.ts`](../../../src/harness/runtime/child/entry.ts) 分流。源码开发时 Bun 运行同目录的 `headless.ts`，单文件程序重启自身。Desktop 复用 `backend.mjs`，子代理运行在 Electron Utility Process 中，协调进程运行在 Electron 的 Node 模式下。详见[子代理执行](tools/subagent.md#执行与取消)和[构建与资源](../development/build.md)。

opi 将技能和模板作为 Markdown 资源读取，不执行外部扩展，也不提供对外 Pi RPC 或 JSON 事件流。
