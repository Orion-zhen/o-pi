# 配置

## 选择配置文件

| 需要调整 | 文件或入口 |
| --- | --- |
| 队列、图片、压缩、缓存保温 | `~/.pi/agent/configs/session.jsonc` |
| 默认模型、常用模型、思考等级、超时、重试 | `~/.pi/agent/configs/model.jsonc` |
| 工具选择、内置功能、Codemode | `~/.pi/agent/configs/tools.jsonc` |
| [Bash 解释器和虚拟环境](../reference/harness/tools/shell.md#解释器选择) | `~/.pi/agent/configs/shell-tools.jsonc` |
| 项目信任、技能、模板 | `~/.pi/agent/configs/resources.jsonc` |
| Pi SDK 更新检查、会话提示和审批、完成提醒 | `~/.pi/agent/configs/notices.jsonc`，或 GUI 的“设置 → 消息通知” |
| 自定义模型服务 | `~/.pi/agent/models.json`，或 GUI 的“设置 → 模型服务” |
| GUI 外观和交互 | GUI 设置，或 `~/.pi/agent/configs/gui.jsonc` |
| 文件工具、网页工具、审批等 | `~/.pi/agent/configs/<模块>.jsonc` |
| MCP 服务 | `~/.pi/agent/mcp.json`，或 GUI 的“设置 → 服务集成” |

opi 不读写 Pi 的用户或项目 `settings.json`，也不会自动迁移。升级时只需按上表将想保留的字段写入对应模块。模型服务、MCP、凭据和会话继续与 Pi 共享。

升级时请从 `shell-tools.jsonc` 删除 `shell_path` 和 `shell_command_prefix`，即使它们的值是 `null`。要指定 Bash，请改用 `bash_path`。需要命令前缀时，请将初始化逻辑写入兼容 Bash 的包装程序。

[随包默认配置](../../configs/defaults/)展示了各模块的出厂设置。用户文件支持注释和尾逗号，删除覆盖字段即可恢复默认。

opi 模块的配置字段统一使用小写下划线命名（`snake_case`），例如 `default_tools` 和 `compaction.reserve_tokens`。共享的 `models.json`、`mcp.json` 及透传给语言服务器的参数保留原格式。

时长统一以秒为单位，字段以 `_seconds` 结尾。从毫秒配置升级时，需将数值除以 1000。例如，LSP 的诊断稳定等待时间写作 `"settle_seconds": 0.15`。

设置 `PI_CODING_AGENT_DIR`，或启动 `opi-web`、`opi` 时传入 `--agent-dir <目录>`，即可切换 Pi 原生配置、opi 模块配置和网页工具的 Cookie 文件。各模块的相对路径见[配置分层](../reference/harness/configuration.md)。

## 添加模型服务

在“设置 → 模型服务”中点击“添加服务”，填写 API 地址、协议和认证信息。保存服务后会自动获取候选。若想将服务和模型一起保存，可在保存前点击“获取模型”。点击“添加模型”选择候选或手动填写模型 ID。保存模型后重载当前会话一次，即可在模型选择器中使用。

也可以编辑 `models.json`：

```json
{
  "providers": {
    "local": {
      "baseUrl": "http://127.0.0.1:8000/v1",
      "api": "openai-completions",
      "apiKey": "local",
      "models": [{ "id": "model-id" }]
    }
  }
}
```

将地址和 ID 替换为服务实际值。示例中的 `local` 是占位密钥，适合允许此认证值的本地服务。密钥可写成环境变量引用，如 `"$MODEL_API_KEY"`。

思考参数、后缀路由和请求体配置见[模型参考](../reference/harness/models/README.md)。

## 选择默认工具

在 GUI 的输入框底部打开工具选择器，再点击保存。本地工作区保存为用户全局默认值。受信任的 SSH 或 WSL 工作区保存到远端项目的 `.pi/configs/tools.jsonc`。如果通过符号链接共享远端项目配置，保存会更新链接指向的文件。目标不存在时，保存失败并保留链接。

保存工具选择时只更新 `default_tools`，保留其他字段和注释。

也可以在 `~/.pi/agent/configs/tools.jsonc` 中设置：

```json
{
  "default_tools": ["read", "find", "grep", "write", "edit", "bash"]
}
```

`default_tools` 列出要启用的全部普通工具。所有平台默认启用 `bash`。要改用 PowerShell，可将列表中的 `bash` 替换为 `powershell`。

默认值和分支恢复规则见[工具选择](../reference/harness/tools/README.md#工具选择)。工具开关不替代[操作审批](../reference/harness/tools/approval.md)。

## 修改模块设置

用户配置只写需要覆盖的字段。例如关闭自动标题，在 `~/.pi/agent/configs/auto-title.jsonc` 中写入：

```json
{ "enabled": false }
```

GUI 设置也可编辑这些模块。修改先保存在草稿中，点击“保存”写入配置，点击“放弃”撤销草稿。

生效时机取决于模块。文件工具和网页工具在后续调用读取配置，自动标题等会话组件需要新建会话或重载资源，Desktop Web 监听设置需要重启应用。详情见[各模块参考](../reference/README.md)。

## 项目配置

受信任的本地工作区可在根目录的 `.pi/configs/` 中覆盖会话、模型、工具和资源配置。`default_project_trust`、`cache_warming` 和通知偏好仅使用用户配置。

文件工具、LSP 和 Discord Presence 支持 `.pi/configs/<模块>.jsonc`。项目配置叠加在用户配置之上，允许字段由模块决定。

例如为项目关闭 Discord 状态，创建 `.pi/configs/discord-presence.jsonc`：

```json
{ "enabled": false }
```

项目规则写入 `AGENTS.md`。可复用技能放在技能目录，重复任务放在提示词模板目录，见[技能](../reference/harness/context/skills.md)和[模板](../reference/harness/context/templates.md)。
