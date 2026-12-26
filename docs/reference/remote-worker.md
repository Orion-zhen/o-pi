# 远程工作区与 worker

opi 在宿主运行会话，通过 SSH 主机、WSL 发行版或容器中的 `opi-remote-worker` 操作项目。所有连接共用客户端、工具和项目信任规则。安装 worker、打开项目和继续会话的步骤见[远程工作区指南](../guides/remote-workspaces.md)。

## 连接与执行位置

宿主按[连接注册表](../../src/harness/workspace/remote/connections/registry.ts)选择启动器。启动器从目标系统的 `PATH` 查找 `opi-remote-worker`。

| 连接模块 | 工作区地址 | 启动方式 |
| --- | --- | --- |
| [SSH](../../src/harness/workspace/remote/connections/ssh/) | `ssh://<别名>[:路径]` | 使用宿主的 OpenSSH 客户端连接 Linux、macOS 或 Windows 主机。 |
| [WSL](../../src/harness/workspace/remote/connections/wsl/) | `wsl://<发行版>[:路径]` | 仅限 Windows 宿主，通过 `wsl.exe` 在指定的发行版内启动 Linux worker。 |
| [容器](../../src/harness/workspace/remote/connections/container/) | `container://<命令>@<名称或 ID>[:路径]` | 执行 `<命令> exec -i <名称或 ID> opi-remote-worker`，不分配终端。 |

1. 宿主的 [`openWorkerSession`](../../src/harness/workspace/remote/client/session.ts) 接管子进程，以 `open-workspace` 发起握手，校验远端平台、工作区根目录、主目录和临时目录。宿主原样发送路径。路径为空时，worker 以自身启动目录为工作区根目录。握手失败或取消时，客户端回收子进程。
2. [worker 入口](../../src/remote-worker/main.ts)从标准输入逐行读取 JSON，标准输出只传[工作区协议](../../src/harness/workspace/remote/protocol.ts)帧，日志写入标准错误。每条连接绑定一个工作区，由 [`server.ts`](../../src/remote-worker/server.ts) 分派操作。
3. [`stdio.ts`](../../src/remote-worker/stdio.ts) 按请求 ID 区分并发操作和取消消息。目录项和项目资源按记录返回，每条记录可跨多个 `data` 帧，以 `update` 帧结束。`ok` 或 `error` 结束整个请求。

[工作区](../../src/harness/workspace/remote/workspace.ts) 提供连接、远端路径、文件系统和项目资源。[会话装配](../../src/harness/runtime/workspace-bindings/remote/session.ts) 将同一条连接交给[文件工具](../../src/harness/tools/files/workspace/remote-tools.ts)、[Shell](../../src/harness/tools/shell/remote.ts) 和 [MCP](../../src/harness/tools/mcp/remote.ts)。每类工具各自编解码请求与结果。

worker 不监听端口，随工作区连接关闭而退出。断线时，已发出但未收到结果的操作报告为结果未知。opi 不自动重放写入，也不回退到宿主执行。

| 功能 | 执行位置与行为 |
| --- | --- |
| 文件工具 | `read`、`find`、`grep`、`write`、`edit` 的普通路径均指向远端，包括绝对路径。worker 直接在远端遍历、匹配、裁剪结果、校验版本和提交写入。搜索不传候选文件原文。显式读取图片或 PDF 时，回传选中的图片或页面。`skill://` 指向当前分支加载的[技能原件](harness/context/skills.md#资源路径)。`read` 通过 `opi://docs/` 读取宿主随包文档。 |
| Shell | 模型在远端运行命令，默认使用 `bash`。远端 `PATH` 中有 `pwsh` 或 `powershell` 时，可手动启用 `powershell`。内置 `!` 始终运行远端 Bash，不随模型工具选择而改变。两者的环境和日志位置见 [Shell 工具](harness/tools/shell.md#执行环境)。 |
| 子代理 | 在宿主调用模型，在远端读写文件、运行命令。任务可指定工作区内的子目录。worker 解析真实路径，拒绝工作区外的目录，包括指向外部的符号链接。最终正文直接返回，不写入远端结果文件。 |
| 语言服务器 | 合并宿主用户和工作区项目的 [LSP 配置](harness/workspace/lsp-configuration.md)，worker 启动语言服务器或连接 TCP 服务，在远端处理文档和诊断。 |
| [网页工具](harness/tools/web.md) | `websearch`、`webfetch` 从宿主发出请求。`webfetch` 将[需要保存的内容](harness/tools/webfetch.md#临时文件)传给 worker，返回远端临时文件路径。 |
| [MCP](harness/tools/mcp.md#配置) | 全局服务在宿主启动或连接。受信任项目的 `.pi/mcp.json` 定义的服务在远端启动 stdio 进程或建立 HTTP 连接。 |
| 审批与遥测 | 宿主按[审批规则](harness/tools/approval-rules.md)检查远端操作，在本机请求确认。模型 Shell 执行时复用审批时准备的命令、工作目录和环境设置。遥测记录写在宿主，worker 计算 Git 提交、工作树状态和差异哈希，不为遥测回传 diff。 |

系统提示词显示远端操作系统。内置 Shell 和带 `platform` 条件的审批规则也按远端平台选择。通过 Codemode 调用文件工具时，路径规则不变。默认工具来源、保存位置和分支恢复见[工具选择](harness/tools/README.md#工具选择)。

## 配置与项目信任

宿主检查会话目录，worker 检查远端项目。仅有 `AGENTS.md` 或空的 `.pi/configs/` 目录不会触发询问。`.pi/SYSTEM.md`、`.pi/APPEND_SYSTEM.md`、`.pi/configs/tools.jsonc` 等属于[受保护资源](../../src/harness/workspace/trust/remote.ts)。宿主根据[项目信任规则](harness/configuration.md#项目信任)决定是否加载。

模型凭据、子代理预设和其他用户配置来自宿主。远端项目按资源类型加载：

- **项目指令**：不要求项目信任。[子代理预设](harness/tools/subagent.md#定义)设为 `project-context: false` 时，跳过个人指令和远端指令请求。否则，opi 先加载宿主个人指令（如 `~/.pi/agent/AGENTS.md`），再用一次请求从远端文件系统根目录到工作目录逐级读取指令，每层取首个匹配文件，如 `AGENTS.override.md`、`AGENTS.md` 或 `CLAUDE.md`。
- **系统提示词**：命名预设不加载个人和项目的系统提示词。主会话和通用子代理仅在信任项目时自动读取工作目录下的 `.pi/SYSTEM.md` 和 `.pi/APPEND_SYSTEM.md`。两者分别优先于宿主用户的同名文件。
- **技能与模板**：自动发现项目技能和模板要求当前会话信任项目。项目技能的搜索范围和同名优先级见[技能发现](harness/context/skills.md#发现)。启用模板发现时，宿主用一次请求让 worker 从远端工作目录的 `.pi/prompts/` 和项目的 `.agents/prompts/` 读取模板。宿主直接解析模板内容，保留远端原始路径。会话使用这份资源目录注册命令并展开模板参数，不扫描宿主会话目录中的项目模板或技能。
- **模块配置**：文件工具、LSP 和 Discord Presence 读取远端项目配置，不要求项目信任。只有已信任的项目才能读取和保存项目默认工具。字段和合并规则见[配置分层](harness/configuration.md#模块配置位置)。

## 会话与输入路径

[宿主](../../src/host/workspace/open.ts)用 `HostSession.cwd` 标识工作区，例如 `ssh://devbox/srv/app`。`HostSession.sdkCwd` 和 `WorkspaceSession.cwd` 指向宿主上的会话目录，供输入历史和 `/import` 解析路径。项目文件始终由 worker 在远端解析。

[会话目录](../../src/harness/workspace/remote/session-state/directory.ts)按连接方式、连接目标和远端真实路径划分。容器命令和容器名称或 ID 共同标识目标。

| 工作区 | 宿主会话目录 |
| --- | --- |
| SSH `devbox:/srv/app` | `~/.pi/agent/ssh-workspaces/devbox/--srv-app--/` |
| WSL `Ubuntu:/srv/app` | `~/.pi/agent/wsl-workspaces/Ubuntu/--srv-app--/` |
| 容器 `podman@dev:/srv/app` | `~/.pi/agent/container-workspaces/podman@dev/--srv-app--/` |

如果同一目标上的两个真实路径编码为相同目录名（如 `/srv/app-core` 和 `/srv/app/core`），opi 拒绝打开第二个工作区。使用 SSH 时，可为第二个目录配置另一个别名，隔离会话与项目信任。
