# 运行时

Web 和 Desktop 使用同一套 opi 会话运行时。独立依赖 `pi-agent-core` 提供代理循环，`pi-ai` 提供模型协议与认证能力，`pi-schema` 负责校验。

## 启动与依赖

| 目录 | 职责 |
| --- | --- |
| `src/harness/` | 工具、配置、审批、技能、子代理和共享业务 |
| `src/gui/` | 共享 React 界面、会话宿主、通信契约和 HTTP/WebSocket 服务 |
| `src/web/` | 解析命令行参数，启动和关闭独立 Web 服务 |
| `src/desktop/` | Electron 窗口、preload 和后台进程 |

`src/harness/runtime/initialize.ts` 处理配置目录和进程初始化。`startApplication` 选择工作区并发布首个会话身份，界面可在装配完成前处理项目信任。`openWorkspaceSession` 统一加载设置、模型和工作区资源，创建 `WorkspaceSession`。`runtime/session/workspace-tools.ts` 装配工具和审批，`runtime/session/bindings.ts` 绑定会话事件和命令。

子代理和 Discord 协调进程共用 `src/harness/runtime/child-entry.ts` 分流。源码开发由 Bun 运行 `headless.ts`，单文件程序重启自身。Desktop 复用 `backend.mjs`：子代理运行在 Electron Utility Process 中，协调进程运行在 Electron 的 Node 模式下。

`WorkspaceSession` 负责队列、取消、重试、压缩和持久化。`Agent` 通过 `prepareRequest` 取得分支消息与工具，执行结果和用量写回同一会话。GUI 的实例与连接管理见 [GUI 架构](../gui/architecture.md)。

## Harness 模块边界

`src/harness/` 根目录只放模块目录。新的源码归入负责该行为的模块。跨模块调用使用具名入口，不经通用工具目录转接。

| 模块 | 职责 |
| --- | --- |
| `runtime/`、`bindings/` | 前者负责启动、会话和安装资源。后者把业务模块接入会话，组合工具注册、参数修复与遥测，不负责实现各工具的业务规则。 |
| `config/` | 负责配置分层、校验、缓存和写入。`values.ts` 只合并、比较配置值，可在浏览器使用。 |
| `project-resources/` | 确定项目资源查找路径、识别需要信任的资源、限量读取文本。`prompt-resources/` 和 `skill-context/` 分别解析提示词模板和技能。 |
| `filesystem/`、`file-tools/` | 前者负责文件系统访问和路径补全。后者负责模型文件工具的参数、限额和结果。 |
| `read-ranges/`、`token-counter/`、`git-worktree/` | 分别提供行页区间解析与合并、词元计数、工作树 Git 命令执行。各自独立于调用它们的工具或宿主。 |
| `notification/`、`presentation/`、`storage/` | 分别负责会话提醒事件、终端控制字符清理、持久化状态。通知投递和界面实现由宿主负责。 |

会话入口通过 `HarnessWorkspace`（`bindings/session.ts`）绑定工作区能力。工具只接收所需的文件、Shell 或项目资源接口。本地与远程会话通过 `bindWorkspaceExecution` 装配同一套工具和审批流程，通过 `workspacePrompt` 组装提示词。需要项目路径时使用 `site.cwd(ctx)` 和 `site.paths`。`ctx.cwd` 是会话目录，在远程会话中位于宿主，不能把它当作远端项目目录。

本地实现直接调用文件系统和进程。`remote-workspaces/` 负责把整次操作交给 worker、检查连接和读取项目模板与技能头部。宿主与工作区的资源划分见 [远程工作区](../remote-workspaces/README.md)。

## 命令行与协议

`opi-web --help` 列出 Web 服务参数。Desktop 接受工作区或会话打开请求。应用不提供独立终端、对外 Pi RPC 或 JSON 事件流，也不发现或执行外部扩展。技能和模板作为 Markdown 资源读取。

GUI 通过 HTTP/WebSocket 或 Electron IPC 传输操作和状态。[子代理](../subagent/execution.md)通过私有通道接收任务与审批，向父进程报告进度。[远端 worker](../remote-workspaces/README.md)通过标准输入输出处理工作区操作。会话 JSONL 只负责持久化和回放。

## 工具注册

`src/harness/bindings/register-tool.ts` 组合工具定义、参数修复和遥测投影。执行结果同时提供模型可见的 `content` 和宿主使用的 `details`，支持结构化返回的工具还声明 `outputSchema`。

GUI 展示结构化工具结果。

## 专题

- [远程工作区](../remote-workspaces/README.md)：执行位置、项目信任与会话目录。
- [配置分层与工具选择](configuration.md)
- [构建与资源](build.md)
- [HEIC 解码依赖](heic.md)
- [系统通知](notifications.md)
- [参数修复](tool-repair.md)
- [测试](testing.md)
- [性能基准](benchmark.md)
