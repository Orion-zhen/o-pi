# 运行时

opi 通过 Pi SDK 提供 TUI、Web 和 Desktop。工具与业务扩展位于 `src/harness/`，三个应用分别装配自己的界面。

## 启动与依赖

| 目录 | 职责 |
| --- | --- |
| `src/harness/` | 工具、配置、审批、技能、子代理和共享业务 |
| `src/tui/` | 调用 Pi `main()`，装配终端界面 |
| `src/gui/` | 共享 React 界面、SDK 会话宿主、通信契约和 HTTP/WebSocket 服务 |
| `src/web/` | 解析命令行参数，启动和关闭独立 Web 服务 |
| `src/desktop/` | Electron 窗口、preload 和后台进程 |

`src/harness/extensions/index.ts` 的 `createHarnessExtensions(options)` 按工作区创建 `InlineExtension[]`。SDK 通过 `resourceLoaderOptions.extensionFactories` 加载扩展。`tools-runtime` 为每个会话创建内置工具和遥测服务，重载和并存会话不共享状态。前端通过 `options` 注入子代理和遥测的呈现方式。

子代理和 Discord 协调进程共用 `src/harness/runtime/child-entry.ts` 分流。源码开发由 Bun 运行 `headless.ts`，单文件程序重启自身。Desktop 复用 `backend.mjs`：子代理运行在 Electron Utility Process 中，协调进程运行在 Electron 的 Node 模式下。

会话、消息队列、重试、压缩、模型调用和工具执行由 SDK 管理。GUI 的实例与连接管理见 [GUI 架构](../gui/architecture.md)。

## Harness 模块边界

`src/harness/` 根目录只放模块目录。新的源码归入负责该行为的模块。跨模块调用使用具名入口，不经通用工具目录转接。

| 模块 | 职责 |
| --- | --- |
| `runtime/`、`extensions/` | 前者负责进程启动与安装资源。后者把业务模块接入 Pi，组合工具注册、参数修复与遥测，不负责实现各工具的业务规则。 |
| `config/` | 负责配置分层、校验、缓存和写入。`values.ts` 只合并、比较配置值，可在浏览器使用。 |
| `project-resources/` | 确定项目资源查找路径、识别需要信任的资源、限量读取文本。`prompt-resources/`、`skill-context/`、`subagent/` 分别解释提示词、技能和子代理资源。 |
| `filesystem/`、`file-tools/` | 前者负责文件系统访问和路径补全。后者负责模型文件工具的参数、限额和结果。 |
| `read-ranges/`、`token-counter/`、`git-worktree/` | 分别提供行页区间解析与合并、词元计数、工作树 Git 命令执行。各自独立于调用它们的工具或宿主。 |
| `notification/`、`presentation/`、`storage/` | 分别负责会话提醒事件、扩展呈现契约与终端文本清理、持久化状态。通知投递和界面实现由宿主负责。 |

会话入口通过 `HarnessWorkspace`（`extensions/session.ts`）绑定工作区能力。工具只接收所需的文件、Shell 或项目资源接口。本地与远程会话通过 `bindWorkspaceTools` 装配同一套工具和审批流程，通过 `workspacePrompt` 组装提示词。需要项目路径时使用 `site.cwd(ctx)` 和 `site.paths`。`ctx.cwd` 是 SDK 的会话目录，在远程会话中位于宿主，不能把它当作远端项目目录。

本地实现直接调用文件系统和进程。`remote-workspaces/` 负责把整次操作交给 worker、检查连接和暂存 SDK 必须从宿主读取的资源。宿主与工作区的资源划分见 [远程工作区](../remote-workspaces/README.md)。

## 外部扩展

本地工作区的 CLI 沿用 Pi 的扩展发现规则：

- 全局 `~/.pi/agent/extensions/`。
- 受信任项目的 `.pi/extensions/`。
- settings 中的 `extensions`。
- `-e/--extension <本地路径>`。

支持 TS、JS、目录入口和 `package.json` 的 `pi.extensions`。项目资源受 Pi 项目信任控制，`--approve` 信任当前项目，`--no-approve` 忽略项目资源。

```bash
opi -e ./my-extension.ts
opi -ne -e ./my-extension.ts
```

`-ne/--no-extensions` 禁用自动发现、settings 扩展、本仓库集成模块和 Pi 内置扩展，保留显式 `-e`。可以通过 `-e builtin:codemode` 单独加载内置扩展。

外部扩展由内嵌 Jiti/Babel 延迟加载，可导入内嵌 Pi SDK 和 TypeBox。其他依赖需安装在扩展可以解析的位置。

`/reload` 重新读取外部扩展和资源并重建状态。静态集成代码修改后需要重新构建和启动。

## 工具注册

`src/harness/extensions/register-tool.ts` 组合工具定义、参数修复和遥测投影。执行结果同时提供模型可见的 `content` 和宿主使用的 `details`，支持结构化返回的工具还声明 `outputSchema`。

工具呈现器由各前端装配。JSON、print 和 RPC 入口按各自协议返回结果。

## 专题

- [远程工作区](../remote-workspaces/README.md)：执行位置、项目信任与会话目录。
- [配置分层与工具选择](configuration.md)
- [构建与资源](build.md)
- [HEIC 解码依赖](heic.md)
- [RPC](rpc.md)
- [系统通知](notifications.md)
- [参数修复](tool-repair.md)
- [测试](testing.md)
- [性能基准](benchmark.md)
