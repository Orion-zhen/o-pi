# 命令索引

在输入框输入 `/` 查看命令。GUI 的帮助在“会话操作 → 命令帮助”，[TUI](../../guides/getting-started.md#tui) 按 `F1` 或输入 `/help`。`<...>` 表示必填参数，`[...]` 表示可选参数。宿主先按[输入原文识别命令](../../../src/harness/context/commands.ts)，只为普通消息组装附件。命令、技能调用和模板不接受附件。即使技能尚未安装或名称不合法，`/skill:` 后紧跟非空名称也会被识别为技能调用。

## GUI 和 TUI 通用

| 命令 | 作用 |
| --- | --- |
| `/skill` | 查看当前分支的[技能加载记录](../harness/context/skills.md#加载与分支) |
| `/skill:<名称> [任务]` | 加载成功后才处理任务。任务可展开一次模板，不会再次加载技能 |
| `/<模板名> [参数]` | 展开[提示词模板](../harness/context/templates.md) |
| `/compact [要求]` | [压缩上下文](../harness/session.md#压缩与重试)，可指定摘要要求 |
| `/prune [force\|restore]` | 评估是否[裁剪工具事务](../harness/context/prune.md)，或强制裁剪、恢复上一次裁剪 |
| `/agents` | 列出[子代理预设](../harness/tools/subagent.md)、可用工具和加载错误 |
| `/approval-check [--powershell] <命令>` | 查看[审批判定](../harness/tools/approval.md#检查与专题)，默认按 Bash 解析，不执行命令 |
| `/mcp login\|logout\|reconnect [服务名]` | 登录、注销或重连 [MCP 服务](../harness/tools/mcp.md) |
| `/lsp [status]`、`/lsp reload` | 查看 [LSP 状态](../harness/workspace/lsp.md#命令)或重置连接 |
| `/lsp diagnostics [路径]` | 查看工作区或指定文件的已知诊断 |
| `/presence [操作]` | 查看或调整 [Discord 活动状态](../harness/integrations/discord-presence.md#命令) |
| `!<命令>`、`!!<命令>` | 在工作区执行 Bash。两者都记录结果，`!!` 将结果排除在模型上下文之外 |

[宿主](../../../src/host/interaction/commands.ts)按 MCP、工具、会话服务、模板、技能的顺序列出命令。同名时只保留首项。参数补全只查询已绑定的 MCP、工具和会话服务命令。

`/skill:<名称>` 优先于同名模板，命令列表也会排除这类模板。关闭 `enable_skill_commands` 只隐藏技能补全和帮助项，仍可手动输入 `/skill:<名称>`。

## TUI 专用

[终端命令](../../../src/tui/commands/catalog.ts)优先于同名模板。GUI 使用[界面操作](../../guides/gui.md)，不保留这些命令名。例如 `new.md` 在 GUI 中可用 `/new` 展开，在 TUI 中 `/new` 始终新建会话。

| 命令 | 作用 |
| --- | --- |
| `/new` | 新建会话 |
| `/tree [用户消息 ID]`、`/fork [用户消息 ID]` | 打开会话树，指定用户消息时从该消息之前创建分支并返回原文 |
| `/name [名称]` | 重命名会话，省略名称时弹出输入框 |
| `/export jsonl` | 将当前分支导出到启动目录 |
| `/import [路径]` | 导入 JSONL，省略路径时弹出输入框 |
| `/copy` | 请求终端复制最后一条助手回复 |
| `/panel`、`/files` | 开关侧栏、浏览工作区文件和 Git 变更 |
| `/settings`、`/help` | 打开会话设置、查看快捷键与命令 |
| `/reload` | 重载配置和资源，保留当前[工具选择](../harness/tools/README.md#工具选择) |
| `/quit` | 退出终端界面 |
| `/model [搜索词或模型 ID]` | 指定 `provider/model_id` 或唯一的模型 ID 可直接选用。其他输入打开[模型选择器](../harness/models/README.md#选择与思考等级)并筛选 |
| `/scoped-models` | 管理常用模型及其顺序 |
| `/thinking [等级]` | 设置当前模型支持的思考等级，省略等级时打开选择界面 |
| `/login`、`/logout` | 打开[提供方认证](../harness/models/configuration.md#认证)界面 |
| `/codex-speed normal\|fast\|ultrafast` | 切换 [OpenAI 请求档位](../harness/models/README.md#请求档位) |
| `/system` | 查看当前[系统提示词](../harness/context/system-prompt.md) |
| `/tools` | 调整[工具选择](../harness/tools/README.md#工具选择)并保存默认值 |
| `/mcp` | 打开当前会话的 MCP 服务开关 |
| `/stats` | 查看[会话消耗、上下文组成与缓存保温](../harness/stats.md) |
| `/usage [refresh]` | 查看或刷新[提供方套餐用量和 API 余额](../harness/models/usage.md) |
| `/telemetry` | 查看[当前采集器报告](../harness/telemetry.md) |

`/import` 在宿主读取文件。本地会话的相对路径从项目工作目录解析，远程会话从[宿主会话目录](../remote-worker.md#会话与输入路径)解析。快捷键、剪贴板和导出规则见[终端命令](../tui.md#终端命令)。
