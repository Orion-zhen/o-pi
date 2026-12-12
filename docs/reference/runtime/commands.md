# 命令索引

在 GUI 或 [TUI](../../guides/getting-started.md#tui) 输入框中执行。`<...>` 表示必填参数，`[...]` 表示可选参数。命令、技能调用和模板不接受附件。输入 `/help` 可查看当前会话的命令和资源来源。

TUI 另有 `/panel` 开关右侧面板。无参数的 `/thinking` 直接选择思考等级。`/copy` 用 OSC 52 请求终端复制最后一条回复，需要终端允许操作剪贴板。输入框中按 `Ctrl+X` 优先复制选区，无选区时等同于 `/copy`。导出请用 `/export jsonl`，文件写入启动 `opi` 的目录，同名文件不会被覆盖。

## 会话与界面

| 命令 | 作用 |
| --- | --- |
| `/new` | 新建会话 |
| `/resume [路径]` | 打开会话列表，或恢复指定会话 |
| `/tree [用户消息 ID]`、`/fork [用户消息 ID]` | 打开[会话树](../gui/sessions.md#分支与历史)，指定用户消息时从该消息之前创建分支并返回原文 |
| `/name [名称]` | 重命名会话，省略名称时弹出输入框 |
| `/export [html\|jsonl]` | 导出会话，默认使用 HTML |
| `/import [路径]` | 导入 JSONL，省略路径时打开导入界面 |
| `/copy` | 显示最后一条助手回复，供复制 |
| `/settings`、`/help` | 分别打开设置和命令帮助 |
| `/reload` | 重载配置和资源，保留当前[工具选择](../tools/README.md#工具选择) |
| `/quit` | 关闭界面 |

`/resume` 和 `/import` 在宿主读取文件。相对路径基于会话的 `cwd`，远程会话的目录见[远程工作区](../workspace/remote.md#会话与输入路径)。

## 模型与上下文

| 命令 | 作用 |
| --- | --- |
| `/model [搜索词或模型 ID]` | 指定 `provider/model_id` 或唯一的模型 ID 可直接选用。其他输入打开[模型管理](../models/README.md#选择与思考等级)并筛选 |
| `/scoped-models` | 管理常用模型及其顺序。在 TUI 中按 `Ctrl+S` 保存常用列表 |
| `/thinking [等级]` | 设置当前模型支持的思考等级，省略等级时打开模型管理 |
| `/login`、`/logout` | 打开[提供方认证](../models/configuration.md#认证)界面 |
| `/codex-speed normal\|fast\|ultrafast` | 切换 [OpenAI 请求档位](../models/README.md#请求档位) |
| `/system` | 查看当前[系统提示词](../context/system-prompt.md) |
| `/skill` | 查看当前分支的[技能加载记录](../context/skills.md#加载与分支) |
| `/skill:<名称> [任务]` | 加载技能，有任务时继续处理 |
| `/<模板名> [参数]` | 展开[提示词模板](../context/templates.md) |
| `/compact [要求]` | [压缩上下文](../session/README.md#压缩与重试)，可指定摘要要求 |
| `/prune [force\|restore]` | 评估是否[裁剪工具事务](../context/prune.md)，或强制裁剪、恢复上一次裁剪 |

## 工具与工作区

| 命令 | 作用 |
| --- | --- |
| `/tools` | 调整[工具选择](../tools/README.md#工具选择)并保存默认值 |
| `/agents` | 列出[子代理预设](../tools/subagent/README.md)、可用工具和加载错误 |
| `/approval-check [--powershell] <命令>` | 查看[审批判定](../tools/approval/README.md#检查与专题)，默认按 Bash 解析，不执行命令 |
| `/mcp` | 打开 [MCP 设置](../tools/mcp.md) |
| `/mcp login\|logout\|reconnect [服务名]` | 登录、注销或重连 MCP 服务 |
| `/lsp [status]`、`/lsp reload` | 查看 [LSP 状态](../workspace/lsp/README.md#命令)或重置连接 |
| `/lsp diagnostics [路径]` | 查看工作区或指定文件的已知诊断 |
| `!<命令>`、`!!<命令>` | 在工作区执行 Bash。两者都记录结果，`!!` 将结果排除在模型上下文之外 |

## 统计与集成

| 命令 | 作用 |
| --- | --- |
| `/stats` | 查看[会话消耗、上下文组成与缓存保温](../observability/stats.md) |
| `/usage [refresh]` | 查看或刷新[提供方套餐用量和 API 余额](../models/usage.md) |
| `/telemetry` | 查看[当前采集器报告](../observability/telemetry.md) |
| `/presence [操作]` | 查看或调整 [Discord 活动状态](../integrations/discord-presence/README.md#命令) |

[命令发现与解析](../../../src/harness/runtime/interactive/commands.ts)按 MCP、工具、会话服务、内置命令、模板、技能的顺序列出命令。同名时列表只保留首项。关闭 `enable_skill_commands` 只隐藏技能补全和帮助项，仍可手动输入 `/skill:<名称>`。
