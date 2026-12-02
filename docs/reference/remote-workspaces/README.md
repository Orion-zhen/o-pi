# 远程工作区

opi 在宿主运行会话，通过 SSH 主机或 WSL 发行版中的 `opi-remote-worker` 操作项目。两种连接共用客户端、工具和项目信任规则。安装 worker、打开项目和继续会话的步骤见[远程工作区指南](../../guides/remote-workspaces.md)。

## 连接与执行位置

`src/harness/remote-workspaces/connections/registry.ts` 登记两种连接方式。各自的连接模块解析地址并启动目标系统 `PATH` 中预装的 worker：

| 连接模块 | CLI 地址 | 启动方式 |
| --- | --- | --- |
| `connections/ssh/` | `--ssh <别名>[:路径]` | 使用宿主的 OpenSSH 客户端连接 Linux、macOS 或 Windows 主机。 |
| `connections/wsl/` | `--wsl <发行版>[:路径]` | 仅限 Windows 宿主，通过 `wsl.exe` 在指定的发行版内启动 Linux worker。 |

共享客户端 `client/` 接管启动器提供的子进程。`openWorkerSession` 通过标准输入输出握手，校验远端平台、工作区根目录、主目录和临时目录。握手失败或取消时，客户端回收子进程。握手成功后，工作区负责关闭连接。

后续请求、结果和取消消息复用同一条连接。目录项和项目资源发现结果按 JSON 记录传输：一条记录可跨多个 `data` 帧，以 `update` 帧结束。worker 随连接退出，不监听端口。断线时，已发出但未收到结果的操作报告为结果未知。opi 不自动重放写入，也不回退到宿主执行。

| 功能 | 执行位置与行为 |
| --- | --- |
| 文件工具 | `read`、`ls`、`find`、`grep`、`write`、`edit` 的普通路径均指向远端，包括绝对路径。worker 直接在远端遍历、匹配、裁剪结果、校验版本和提交写入。搜索不传候选文件原文。显式读取图片或 PDF 时，回传选中的图片或页面。`skill://` 指向当前分支加载的[技能原件](../skill-context/README.md#资源路径)。 |
| Shell | 模型 Shell 在远端运行。Windows 默认启用 `powershell`，也可启用 `bash`。Linux 和 macOS 只提供 `bash`。内置 `!` 始终运行远端 Bash，不随模型工具选择而改变。两者的环境和日志位置见 [Shell 工具](../shell-tools/README.md#执行环境)。 |
| 子代理 | 在宿主调用模型，在远端读写文件、运行命令。独立任务可指定子目录，worker 解析真实路径并拒绝工作区外的目录，包括指向外部的符号链接。分支任务沿用父会话工作目录。结果写入远端 `.pi/subagents/runs/`。 |
| 语言服务器 | 合并宿主用户和工作区项目的 [LSP 配置](../lsp/README.md)，worker 启动语言服务器或连接 TCP 服务，在远端处理文档和诊断。 |
| 网页工具与 MCP | `websearch`、`webfetch` 从宿主发出请求。全局 `mcp.json` 定义的服务从宿主启动或连接。受信任的工作区读取自己的 `.pi/mcp.json`，在工作区启动 stdio 进程或建立 HTTP 连接。远端项目必须用 `command` 或 `url` 完整定义服务。同名项目服务替换当前会话中的全局服务。仅设置 `enabled` 或 `exposure` 等字段的条目会报配置错误，不影响全局服务。`--no-mcp` 关闭两者。 |
| 审批与遥测 | 宿主按[审批规则](../approval-gate/rules.md)检查远端操作，在本机请求确认。模型 Shell 执行时复用审批时准备的命令、工作目录和环境设置。遥测记录写在宿主，worker 计算 Git 提交、工作树状态和差异哈希，不为遥测回传 diff。 |

GUI 和 TUI 只读远端 MCP 配置。要修改项目服务，请在远端编辑 `.pi/mcp.json`。宿主全局 `mcp.json` 仍可编辑。GUI 工具面板中的会话开关不写入这两个文件。

系统提示词显示远端操作系统。内置 Shell 和带 `platform` 条件的审批规则也按远端平台选择。新的远程会话以远端平台的内置工具为默认值，不继承宿主或远端的全局工具设置。受信任的工作区可以用项目根目录的 `.pi/settings.json` 覆盖默认值，opi 只读取 `defaultTools` 字段。`--tools` 和 `--no-tools` 仍可覆盖项目选择。恢复会话时沿用分支记录的工具选择。

在 `/tools` 中按 `Ctrl+S`，或在 GUI 工具面板点击“保存项目默认”，会将选择写入远端项目的 `.pi/settings.json`。不保存只影响当前会话。未信任的项目仍可临时切换工具，但不读取或保存项目默认值。通过 Codemode 调用文件工具时，路径规则不变。

## 配置与项目信任

worker 使用 Pi SDK 的原生规则判断是否需要询问信任。仅有 `AGENTS.md`、`.pi/agents/` 或 `.pi/configs/` 不会触发询问。项目的 `.pi/SYSTEM.md`、`.pi/APPEND_SYSTEM.md` 等 SDK 受保护资源会触发信任流程。Web 和 Desktop 新建或重载会话时沿用已有会话决定。没有会话决定且发现受保护资源时，才进入项目信任流程。

传入 `--approve` 或 `--no-approve` 时，CLI 直接使用指定的信任决定，不探测远端信任资源。未指定时，CLI 在启动及新建、切换、分支会话前检查资源。原地 `/reload` 沿用 Pi 的当前信任决定。空项目新增受保护资源后，TUI 的 `/reload` 可能直接加载资源并保存信任。要先重新确认，请使用 `/new` 或重新启动 CLI。

模型凭据和其他用户配置仍来自宿主。远端项目按资源类型加载：

- **项目指令**：不要求项目信任。opi 先加载宿主个人指令（如 `~/.pi/agent/AGENTS.md`），再用一次请求从远端文件系统根目录到工作目录逐级读取指令，每层取首个匹配文件，如 `AGENTS.override.md`、`AGENTS.md` 或 `CLAUDE.md`。`--no-context-files` 同时关闭个人指令和项目指令。
- **系统提示词**：仅在信任项目时自动读取工作目录下的 `.pi/SYSTEM.md` 和 `.pi/APPEND_SYSTEM.md`。两者分别优先于宿主用户的同名文件，显式 `--system-prompt` 和 `--append-system-prompt` 分别优先于自动发现。`--no-context-files` 不关闭这两项。
- **技能与模板**：自动发现项目技能和模板要求当前会话信任项目。项目技能的搜索范围和同名优先级见[技能发现](../skill-context/README.md#发现)。启用模板发现时，宿主用一次请求让 worker 从远端工作目录的 `.pi/prompts/` 和项目的 `.agents/prompts/` 读取模板。宿主按原文件名暂存 Markdown，由 Pi SDK 注册命令、解析模板并展开参数。
- **模块配置**：与本地工作区一样，不要求项目信任。文件工具、LSP、子代理和 Discord Presence 读取工作区项目配置，字段和合并规则见[配置分层](../runtime/configuration.md#合并与校验)。
- **子代理定义**：宿主启用 `allow_project_agents` 时，worker 查找最近的 `.pi/agents/` 并读取定义。宿主解析定义，按宿主配置与用户级子代理合并。

opi 不从远端加载扩展。第三方扩展在宿主运行，可以访问宿主文件、启动进程或接管 `!`。它们自己的文件和命令操作不会自动转发到远端。`--no-extensions` 的作用范围见[外部扩展](../runtime/README.md#外部扩展)。

## 会话与输入路径

CLI 和 GUI 共用宿主的会话记录。`session-state/` 按连接方式、SSH 别名或 WSL 发行版名称、远端真实路径划分默认会话目录：

| 工作区 | 宿主会话目录 |
| --- | --- |
| SSH `devbox:/srv/app` | `~/.pi/agent/ssh-workspaces/devbox/--srv-app--/` |
| WSL `Ubuntu:/srv/app` | `~/.pi/agent/wsl-workspaces/Ubuntu/--srv-app--/` |

如果同一目标上的两个真实路径编码为相同目录名（如 `/srv/app-core` 和 `/srv/app/core`），opi 拒绝打开第二个工作区。使用 SSH 时，可为第二个目录配置另一个别名，隔离会话与项目信任。

| 输入 | 路径解析位置 |
| --- | --- |
| 会话路径（`--session-dir`、`--session`、`--fork`），显式指定的扩展、技能、主题或模板路径 | 宿主。相对路径以本机启动目录为准。 |
| CLI 的 `@file` 附件 | 远端。接受相对路径、绝对路径或 `~/`，每个附件上限为 32 MiB。RPC 不接收 CLI 附件。 |
| TUI 输入 | 项目路径在远端补全。从宿主剪贴板粘贴的文件或图片作为消息附件提交，不写入远端项目。 |
