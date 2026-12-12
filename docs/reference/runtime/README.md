# 运行时

Web 和 Desktop 使用同一套 opi 会话运行时。独立依赖 `pi-agent-core` 提供代理循环，`pi-ai` 提供模型协议与认证能力，`pi-schema` 负责校验。

## 启动与依赖

| 目录 | 职责 |
| --- | --- |
| `src/harness/` | 工具、配置、审批、技能、子代理和共享业务 |
| `src/gui/` | 共享 React 界面、会话宿主、通信契约和 HTTP/WebSocket 服务 |
| `src/web/` | 解析命令行参数，启动和关闭独立 Web 服务 |
| `src/desktop/` | Electron 窗口、preload 和后台进程 |
| `src/remote-worker/` | 在 SSH 或 WSL 工作区执行宿主提交的操作 |

`src/harness/runtime/initialize.ts` 处理配置目录和进程初始化。`startApplication` 选择工作区并发布首个会话身份，界面可在装配完成前处理项目信任。交互入口 `InteractiveSession.open` 和子代理都调用 `openWorkspaceSession` 加载设置、模型和工作区资源，创建 `WorkspaceSession`。`session/tools/execution.ts` 装配工具和审批，`session/observers.ts` 绑定会话事件和命令。

子代理和 Discord 协调进程共用 `runtime/child/entry.ts` 分流。源码开发由 Bun 运行同目录的 `headless.ts`，单文件程序重启自身。Desktop 复用 `backend.mjs`。子代理运行在 Electron Utility Process 中，协调进程运行在 Electron 的 Node 模式下。

`WorkspaceSession` 负责队列、取消、重试、压缩和持久化。`Agent` 通过 `prepareRequest` 取得分支消息与工具，执行结果和用量写回同一会话。GUI 的实例与连接管理见 [GUI 架构](../gui/architecture.md)。

## 交互入口

界面提供 `InteractivePresentation` 接收提问、审批、编辑器更新、视图和导出请求。启动期间可通过 `InteractionLifetime` 取消等待。会话就绪后，界面将操作交给 [`InteractiveSession.dispatch`](../../../src/harness/runtime/interactive/session.ts)。

- [`actions.ts`](../../../src/harness/runtime/interactive/actions.ts) 定义会话操作和参数。按钮直接提交操作。输入框提交原文和附件，`input.ts` 负责目录检查、输入历史和附件组装。`commands.ts` 统一处理命令发现、补全和解析。比如 `/name 示例` 和改名按钮最终执行同一项 `rename` 操作。
- 普通消息进入 `WorkspaceSession.prompt`，由会话处理技能、模板、排队和模型调用。`!` 和 `!!` 进入会话的 Shell，进度通过会话事件传递。子代理从任务直接进入会话，跳过交互命令和用户输入历史。
- `runtime/navigation.ts` 处理新建时的偏好继承、分支起点和原文、恢复与导入。可能替换当前会话的命令先返回导航请求，调用方结束对原会话的占用后，再切换当前客户端。
- 持久化随执行完成。嵌套写入的 diff 在工具事件发出前写入会话，供历史回放使用，既不依赖界面订阅，也不进入模型上下文。

## Harness 模块边界

`src/harness/` 根目录按职责划分。下表中的目录相对这个根目录。模块的命令、注册入口和专用类型与实现放在一起，跨模块直接导入负责该行为的文件。

| 目录 | 职责与查找入口 |
| --- | --- |
| [`runtime/`](../../../src/harness/runtime/) | 启动应用、打开会话和加载服务。`interactive/` 处理用户操作，`child/` 分派子进程，`workspace-bindings/` 定位工作区，将本地或远程能力绑定到会话。 |
| [`session/`](../../../src/harness/session/) | `workspace-session.ts` 管理活跃会话。`turn/` 处理输入和回合，`tools/` 维护当前工具集和调用顺序，`history/` 读写 JSONL、回放分支并导出，`settings/` 管理会话设置。 |
| [`tools/`](../../../src/harness/tools/) | 文件、Shell、网页、技能、子代理、Codemode 和 MCP 工具。共用机制按 `discovery/`、`defaults/`、`repair/` 和 `approval/` 划分。 |
| [`context/`](../../../src/harness/context/) | `resources/` 管理技能和模板目录，`skills/`、`templates/` 和 `system-prompt/` 准备输入。`convert.ts` 转换模型消息，`budget.ts` 估算用量，`prune/` 裁剪工具事务，`compaction/` 生成摘要。 |
| [`models/`](../../../src/harness/models/) | `config/` 和 `auth/` 读取模型配置与凭据，`discovery/` 探测服务，`catalog/` 构建目录，`selection/` 选择模型及思考等级，`requests/` 发送请求和预热缓存，`usage/` 查询提供方额度。 |
| [`workspace/`](../../../src/harness/workspace/) | 工作区路径和执行能力。`config/` 合并配置，`trust/` 管理信任，`resources/` 查找并限量读取项目文件，`filesystem/`、`code-index/` 和 `lsp/` 提供文件与代码服务，`remote/` 负责连接和协议。 |
| [`platform/`](../../../src/harness/platform/) | 安装资源、进程、存储、工作线程、媒体编解码、语法树和文本处理。这里的代码独立于会话和具体工具。 |
| [`observability/`](../../../src/harness/observability/) | `stats/` 汇总会话用量和上下文组成，`message-performance/` 记录消息性能，`telemetry/` 采集调用事实并生成报告。 |
| [`integrations/`](../../../src/harness/integrations/) | `attention.ts` 产生提醒事件，宿主负责投递。`discord-presence/` 和 `o-pet/` 维护外部应用连接并响应会话事件。 |

### 会话与执行端

`session/workspace.ts` 定义 `HarnessWorkspace`。`runtime/workspace-bindings/local.ts` 和 `runtime/workspace-bindings/remote/session.ts` 提供两种实现。会话通过 `bindWorkspaceExecution` 装配同一套工具和审批流程，通过 `workspacePrompt` 组装提示词。工具只接收所需的文件、Shell 或项目资源接口。

项目路径使用 `site.cwd(ctx)` 和 `site.paths`。`ctx.cwd` 是会话目录，远程会话的该目录位于宿主。`workspace/remote/client/` 把整次操作交给 worker。宿主与工作区的资源划分见[远程工作区](../remote-workspaces/README.md)。

### 模型上下文与会话历史

`session/history/projection.ts` 从持久化条目还原分支消息。`context/` 负责决定发给模型的内容和预算。例如，技能工具的声明在 `tools/skill.ts`，加载记录和可见性在 `context/skills/`。压缩时机、取消与重试由 `session/recovery.ts` 协调，截断点选择和摘要生成由 `context/compaction/` 负责。

## 命令行与协议

`opi-web --help` 列出 Web 服务参数。Desktop 接受工作区或会话打开请求。应用不提供独立终端、对外 Pi RPC 或 JSON 事件流，也不发现或执行外部扩展。技能和模板作为 Markdown 资源读取。

GUI 通过 HTTP/WebSocket 或 Electron IPC 传输操作和状态。[子代理](../subagent/execution.md)通过私有通道接收任务与审批，向父进程报告进度。[远端 worker](../remote-workspaces/README.md)通过标准输入输出处理工作区操作。会话 JSONL 只负责持久化和回放。

## 工具注册

文件、Shell、网页和子代理工具分别在 `tools/{files,shell,web,subagent}/register.ts` 声明。`tools/register.ts` 组合参数修复和遥测投影。`session/tools/execution.ts` 把工具绑定到工作区，`session/tools/loadout.ts` 根据本轮可见性生成工具目录。执行结果同时提供模型可见的 `content` 和宿主使用的 `details`，支持结构化返回的工具还声明 `outputSchema`。

## 专题

- [远程工作区](../remote-workspaces/README.md)：执行位置、项目信任与会话目录。
- [配置分层与工具选择](configuration.md)
- [构建与资源](build.md)
- [HEIC 解码依赖](heic.md)
- [系统通知](notifications.md)
- [参数修复](tool-repair.md)
- [测试](testing.md)
- [性能基准](benchmark.md)
