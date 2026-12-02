# 配置分层

## Pi 原生配置

Pi 管理 `settings.json`、`models.json`、`keybindings.json`、认证、主题和会话。默认目录是 `~/.pi/agent/`，通过 `PI_CODING_AGENT_DIR` 可改变该目录。`opi --agent-dir <目录>` 优先于环境变量。

编辑器 schema 位于 `https://pi.dev/schemas/`，对应 `settings.schema.json`、`models.schema.json`、`keybindings.schema.json` 和 `theme.schema.json`。

[settings 示例](../../../agent/settings.example.jsonc)包含常用体验配置。模型扩展字段见[模型配置](../models/configuration.md)。

## 模块配置位置

模块 JSONC 按以下顺序合并：

```text
安装资源目录/agent/defaults/<name>.jsonc
~/.pi/agent/configs/<name>.jsonc
项目/.pi/configs/<name>.jsonc
```

默认层随应用发布。用户层和项目层填写覆盖字段，文件可以省略。打包程序的默认层来自提取或随包分发的资源目录。

| 模块 | 用户路径环境变量 | 项目路径环境变量 | 项目根目录环境变量 |
| --- | --- | --- | --- |
| approval-gate | `PI_APPROVAL_GATE_CONFIG` | — | — |
| auto-title | `PI_AUTO_TITLE_CONFIG` | — | — |
| shell-tools | `PI_SHELL_TOOLS_CONFIG` | — | — |
| discord-presence | `PI_DISCORD_PRESENCE_CONFIG` | `PI_DISCORD_PRESENCE_PROJECT_CONFIG` | `PI_DISCORD_PRESENCE_PROJECT_ROOT` |
| file-tools | `PI_FILE_TOOLS_CONFIG` | `PI_FILE_TOOLS_PROJECT_CONFIG` | `PI_FILE_TOOLS_PROJECT_ROOT` |
| lsp | `PI_LSP_CONFIG` | `PI_LSP_PROJECT_CONFIG` | `PI_LSP_PROJECT_ROOT` |
| subagent | `PI_SUBAGENT_USER_CONFIG` | `PI_SUBAGENT_PROJECT_CONFIG` | `PI_SUBAGENT_PROJECT_ROOT` |
| gui | `PI_GUI_CONFIG` | — | — |
| tui | `PI_TUI_CONFIG` | — | — |
| web-tools | `PI_WEB_TOOLS_CONFIG` | — | — |

各模块默认从当前 Pi 配置目录的 `configs/` 读取用户配置。表中的用户路径环境变量优先于该默认路径。

项目配置依次使用：指定的项目配置文件、指定根目录下的 `.pi/configs/`、从工作目录向上找到的最近 `.pi/configs/`。查找以最近的 `.pi` 目录为准，与 Git 边界无关。

## 合并与校验

每层配置的根值必须是对象。普通对象递归合并，数组和标量由高层整体替换。默认文件包含完整固定字段，用户和项目文件接受部分字段。

特殊规则：

| 模块 | 规则 |
| --- | --- |
| Discord Presence | `profiles.<name>.details` 整体替换 |
| 文件工具 | 项目层只追加 `blocked_path`、`ignored_path`，可以覆盖限制和 `ignore.builtin_profile` |
| LSP | 用户 `servers` 整体替换默认集合，项目 `servers` 按 ID 合并，`languages` 按语言 ID 合并 |
| 子代理 | 项目层只接受并发、超时、重试和输出预算等运行参数 |

SSH 会话从宿主读取默认配置和用户配置，从远端工作区读取模块的项目配置，与本地一样不要求项目信任。文件工具、LSP、子代理和 Discord Presence 沿用各自的项目层合并规则。项目路径和项目路径环境变量在工作区一端解析，不从宿主启动目录查找。

本地配置和 GUI 协议使用 `pi-schema` 校验，不启用类型转换。工具声明和原生模型配置组合保留 SDK 扩展接口的 TypeBox 类型边界。

加载器接受 UTF-8 BOM。非法 JSONC、未知字段、错误类型和语义错误会使配置加载失败。模块决定如何呈现错误，例如文件工具返回 `CONFIG_ERROR`。

一次本地加载只解析一次配置路径。读取前后比较文件指纹，最多读取三次以取得稳定快照。文件工具和网页工具分别缓存本地快照，同一快照的并发调用共用读取，每次返回独立副本。SSH 项目层不使用本地快照缓存。

GUI 编辑器从同一份文件原文生成表单与错误信息。保存时校验字段、检查原文版本，再原子替换文件。生效时机见各模块文档。

## 工具选择

本地工作区使用 Pi 的 `settings.json.defaultTools`：

- 未配置：采用注册时的默认启用状态。
- 工具名列表：替换默认集合。
- 仅含 `+name` / `-name`：在默认集合上增减。
- 全局空列表：禁用全部工具。
- 项目空列表：继承全局选择。

CLI `--tools` 优先于 settings。恢复会话时，增减形式作用于历史工具集合，显式列表替换历史选择。

TUI 的 `/tools` 用 Enter 或空格切换工具。GUI 提供对应工具面板。TUI 的保存快捷键是 Ctrl+S。本地工作区保存为全局默认值，受信任的 [远程工作区](../remote-workspaces/README.md)保存为远端项目默认值。`tool_search` 由候选状态自动管理，保存默认值时排除。

`/reload` 保留重载前的工具选择，即使尚未发送请求。重新打开会话或导航到已有请求的分支时，普通工具沿用该分支最后一次请求的选择，包括空选择。新安装的普通工具仍可在 `/tools` 中手动启用。切换模型不改变选择。

GUI 的保存按钮比较当前选择与写入目标的默认工具。重载会话不会把未保存的选择当作默认值。

Windows 本地工作区默认启用 `powershell`，也可手动启用 `bash`。Linux 和 macOS 本地工作区只提供 `bash`。[远程工作区](../remote-workspaces/README.md)按远端平台采用相同的默认选择。两种工具共用环境、超时、日志与结构化输出，见 [Shell 工具](../shell-tools/README.md)。

`codemode` 默认关闭。子代理工具取决于可用代理定义。Codemode 下脚本工具的可调用范围见 [Codemode](../codemode/README.md)。

## 配置来源

`CONFIG_DEFINITIONS` 集中声明路径、配置范围和项目专用 schema。加载器按 schema 路径和是否要求完整默认字段缓存校验器，统一使用 `ConfigError` 携带路径和校验详情，模块只处理自身的合并规则与语义检查。

实现位于 `src/harness/config/`。GUI 文件编辑位于 `src/gui/host/config/`。字段约束见 [`agent/schemas/`](../../../agent/schemas/)，默认值见 [`agent/defaults/`](../../../agent/defaults/)。
