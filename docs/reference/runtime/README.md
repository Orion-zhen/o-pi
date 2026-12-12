# 运行时

opi 通过 Pi SDK 提供 Web 和 Desktop。工具与业务扩展位于 `src/harness/`，两个入口共用会话运行时。

## 启动与依赖

| 目录 | 职责 |
| --- | --- |
| `src/harness/` | 工具、配置、审批、技能、子代理和共享业务 |
| `src/gui/` | 共享 React 界面、SDK 会话宿主、通信契约和 HTTP/WebSocket 服务 |
| `src/web/` | 解析命令行参数，启动和关闭独立 Web 服务 |
| `src/desktop/` | Electron 窗口、preload 和后台进程 |

`src/harness/runtime/open-session.ts` 创建工作区会话。`runtime/session/workspace-tools.ts` 装配工具和审批，`runtime/session/bindings.ts` 绑定会话事件和命令。

子代理和 Discord 协调进程共用 `src/harness/runtime/child-entry.ts` 分流。源码开发由 Bun 运行 `headless.ts`，单文件程序重启自身。Desktop 复用 `backend.mjs`：子代理运行在 Electron Utility Process 中，协调进程运行在 Electron 的 Node 模式下。

会话、消息队列、重试、压缩、模型调用和工具执行由 SDK 管理。GUI 的实例与连接管理见 [GUI 架构](../gui/architecture.md)。

## Harness 模块边界

`src/harness/` 根目录只放模块目录。新的源码归入负责该行为的模块。跨模块调用使用具名入口，不经通用工具目录转接。

| 模块 | 职责 |
| --- | --- |
| `runtime/`、`bindings/` | 前者负责进程启动与安装资源。后者把业务模块接入 Pi，组合工具注册、参数修复与遥测，不负责实现各工具的业务规则。 |
| `config/` | 负责配置分层、校验、缓存和写入。`values.ts` 只合并、比较配置值，可在浏览器使用。 |
| `project-resources/` | 确定项目资源查找路径、识别需要信任的资源、限量读取文本。`prompt-resources/` 和 `skill-context/` 分别解析提示词模板和技能。 |
| `filesystem/`、`file-tools/` | 前者负责文件系统访问和路径补全。后者负责模型文件工具的参数、限额和结果。 |
| `read-ranges/`、`token-counter/`、`git-worktree/` | 分别提供行页区间解析与合并、词元计数、工作树 Git 命令执行。各自独立于调用它们的工具或宿主。 |
| `notification/`、`presentation/`、`storage/` | 分别负责会话提醒事件、终端控制字符清理、持久化状态。通知投递和界面实现由宿主负责。 |

会话入口通过 `HarnessWorkspace`（`bindings/session.ts`）绑定工作区能力。工具只接收所需的文件、Shell 或项目资源接口。本地与远程会话通过 `bindWorkspaceExecution` 装配同一套工具和审批流程，通过 `workspacePrompt` 组装提示词。需要项目路径时使用 `site.cwd(ctx)` 和 `site.paths`。`ctx.cwd` 是 SDK 的会话目录，在远程会话中位于宿主，不能把它当作远端项目目录。

本地实现直接调用文件系统和进程。`remote-workspaces/` 负责把整次操作交给 worker、检查连接和暂存 SDK 必须从宿主读取的资源。宿主与工作区的资源划分见 [远程工作区](../remote-workspaces/README.md)。

## 外部扩展

opi 静态装配工具和命令，不加载外部扩展。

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
