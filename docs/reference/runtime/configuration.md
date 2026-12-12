# 配置分层

## 配置与会话目录

opi 与 Pi 共用 `models.json`、`mcp.json`、认证和 JSONL 会话。opi 不读写用户和项目的 `settings.json`，也不会因该文件存在而询问项目信任。默认目录是 `~/.pi/agent/`，可用 `PI_CODING_AGENT_DIR` 或优先级更高的 `opi-web --agent-dir <目录>` 切换。登录用的设备 ID 单独保存在 `state/device-id`。

## 模块配置位置

模块 JSONC 按以下顺序合并：

```text
安装资源目录/agent/defaults/<name>.jsonc
~/.pi/agent/configs/<name>.jsonc
项目/.pi/configs/<name>.jsonc
```

默认层随应用发布。用户层和项目层填写覆盖字段，文件可以省略。打包程序的默认层来自内嵌或随包分发的资源目录。

[配置指南](../../guides/configuration.md)列出了各文件的用途。会话启动和重载时读取以下模块。

| 模块 | 项目覆盖 |
| --- | --- |
| [session](../../../agent/defaults/session.jsonc) | 受信任的本地项目，`cache_warming` 除外 |
| [model](../../../agent/defaults/model.jsonc) | 受信任的本地项目 |
| [tools](../../../agent/defaults/tools.jsonc) | 受信任的本地项目可设置 `default_tools`、`extensions` 和 Codemode 参数。受信任的远端项目仅使用 `default_tools` |
| [resources](../../../agent/defaults/resources.jsonc) | 受信任的本地项目，`default_project_trust` 除外 |
| [notices](../../../agent/defaults/notices.jsonc) | 仅用户 |

这些项目文件只从工作区根目录的 `.pi/configs/` 读取。技能和模板的相对路径基准仍分别为用户目录和项目的 `.pi/`。

`discord-presence`、`file-tools` 和 `lsp` 还支持项目配置：从工作目录向上找到最近的 `.pi` 目录，读取其中的 `configs/<name>.jsonc`。查找与 Git 边界无关。

## 合并与校验

每层配置的根值必须是对象。普通对象递归合并，数组和标量由高层整体替换。默认文件包含 opi 定义的全部固定字段。用户和项目文件接受部分字段。模型的 `transport`、`thinking_budgets`、`websocket_connect_timeout_seconds`、`retry.max_agent_delay_seconds` 和 `retry.provider` 可按需覆盖，省略时由 SDK 处理。

特殊规则：

| 模块 | 规则 |
| --- | --- |
| Discord Presence | `profiles.<name>.details` 整体替换 |
| 文件工具 | 项目层只追加 `blocked_path`、`ignored_path`，可以覆盖限制和 `ignore.builtin_profile` |
| LSP | 用户 `servers` 整体替换默认集合，项目 `servers` 按 ID 合并，`languages` 按语言 ID 合并 |

SSH 会话从宿主读取默认配置和用户配置，从远端工作区读取项目配置。文件工具、LSP 和 Discord Presence 的项目层不要求项目信任。项目路径在工作区一端解析，不从宿主启动目录查找。

本地配置和 GUI 协议使用 `pi-schema` 校验，不启用类型转换。工具参数与模型配置使用 TypeBox 描述。

加载器接受 UTF-8 BOM。非法 JSONC、未知字段、错误类型和语义错误会使配置加载失败。模块决定如何呈现错误，例如文件工具返回 `CONFIG_ERROR`。

异步模块加载器在一次本地加载中只解析一次配置路径。读取前后比较文件指纹，最多读取三次以取得稳定快照。文件工具和网页工具分别缓存本地快照，同一快照的并发调用共用读取，每次返回独立副本。SSH 项目层不使用本地快照缓存。

GUI 编辑器从同一份文件原文生成表单与错误信息。保存时校验字段、检查原文版本，再原子替换文件。生效时机见各模块文档。

## 工具选择

本地工作区读取 `configs/tools.jsonc` 中的 `default_tools`。

- 省略字段时继承上一层。出厂预设来自[随包配置](../../../agent/defaults/tools.jsonc)的 `default_tools`。
- `$shell` 按工作区平台展开为 `shell.windows` 或 `shell.other`。`+$shell` 和 `-$shell` 分别添加和移除平台默认 Shell。工具面板保存时保留占位符和显式选择的工具名。
- 工具名列表：替换默认集合。
- 仅含 `+name` / `-name`：在默认集合上增减。
- 全局空列表：禁用全部工具。
- 项目空列表：继承全局选择。

GUI 的 `/tools` 打开工具面板，可以调整和保存默认选择。本地工作区保存为全局默认值，受信任的 [远程工作区](../remote-workspaces/README.md)保存为远端项目默认值。`tool_search` 由候选状态自动管理，保存默认值时排除。已有的 `+tool_search` 或 `-tool_search` 策略会保留。保存空选择并保留策略时，列表以 `"read", "-read"` 开头，抵消后为空，避免只有增减项时继承默认工具。

`/reload` 保留重载前的工具选择，即使尚未发送请求。重新打开会话或导航到已有请求的分支时，普通工具沿用该分支最后一次请求的选择，包括空选择。新安装的普通工具仍可在 `/tools` 中手动启用。切换模型不改变选择。

GUI 的保存按钮比较当前选择与写入目标的默认工具。重载会话不会把未保存的选择当作默认值。

Windows 本地工作区默认启用 `powershell`，也可手动启用 `bash`。Linux 和 macOS 本地工作区只提供 `bash`。[远程工作区](../remote-workspaces/README.md)按远端平台采用相同的默认选择。两种工具共用环境、超时、日志与结构化输出，见 [Shell 工具](../shell-tools/README.md)。

`codemode` 默认关闭。子代理工具不要求预先定义代理。Codemode 下脚本工具的可调用范围见 [Codemode](../codemode/README.md)。

## 配置来源

`CONFIG_DEFINITIONS` 集中声明路径、配置范围和项目专用 schema。加载器按 schema 路径和是否要求完整默认字段缓存校验器，统一使用 `ConfigError` 携带路径和校验详情，模块只处理自身的合并规则与语义检查。

实现位于 `src/harness/workspace/config/`。GUI 文件编辑位于 `src/gui/host/config/`。字段约束见 [`agent/schemas/`](../../../agent/schemas/)，默认值见 [`agent/defaults/`](../../../agent/defaults/)。
