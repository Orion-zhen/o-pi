# 工具

GUI 在输入框下方打开工具选择器，TUI 输入 `/tools`。模型能否直接调用某个工具，还取决于工具的暴露方式和 Codemode 状态。调用能否执行由[审批](approval.md)和工作区策略决定。

| 工具 | 接口与行为 |
| --- | --- |
| [文件](files/README.md) | [find](files/find.md)、[grep](files/grep.md)、[read](files/read.md)、[write](files/write.md)、[edit](files/edit.md) |
| [Shell](shell.md) | `bash`、`powershell` 的执行环境、超时、输出和日志 |
| [网页](web.md) | [websearch](websearch.md)、[webfetch](webfetch.md)、[网络与 Cookie](web.md#网络配置) |
| [技能](../context/skills.md) | `skill` 按名称加载正文，在当前分支授权 `skill://` 资源 |
| [子代理](subagent.md) | `subagent` 委派任务，可选用预设，见[执行与取消](subagent.md#执行与取消) |
| [MCP](mcp.md) | 服务配置、认证、工具暴露和会话开关 |
| [Codemode](codemode.md) | 工具发现、[脚本接口](codemode-scripts.md)与结构化结果，默认关闭 |

## 工具选择

新会话从 [`tools.jsonc`](../../../../configs/defaults/tools.jsonc) 的 `default_tools` 取得默认值。工具选择器可临时调整当前选择。保存时只更新目标文件的 `default_tools`，不改动其他字段。操作示例见[配置指南](../../../guides/configuration.md#选择默认工具)。

| 工作区 | 默认值来源 | 保存位置 |
| --- | --- | --- |
| 本地 | 随包预设、用户配置、受信任项目配置依次生效 | 用户 `configs/tools.jsonc` |
| [SSH 或 WSL](../../remote-worker.md) | 随包预设，受信任项目可覆盖。不读取两端的用户工具选择 | 远端项目 `.pi/configs/tools.jsonc`，未信任时不能保存 |

- 省略 `default_tools` 时继承上一层。非空字符串数组替换普通工具集合。远端项目配置为空文件或 `default_tools` 类型错误时，会话报告错误并停用默认工具保存，修正配置后重载即可。
- 用户配置和远端项目配置中的空列表清空普通工具。本地项目空列表继承用户选择。
- 所有平台默认启用 `bash`。工作区的 `PATH` 中有 `pwsh` 或 `powershell` 时，可手动启用 `powershell`。
- `tool_search` 随[候选工具](codemode.md#工具发现)自动管理，不作为普通工具保存。
- [MCP](mcp.md) 工具和服务开关随分支恢复。发现、加载或切换 MCP 工具不影响默认值比较，保存普通工具时也不会写入 MCP 工具名。

重载资源保留重载前的选择，即使尚未发送请求。保存按钮比较当前选择与写入目标的默认值，重载不会把未保存的选择当作默认值。切换模型不改变选择。

重新打开会话或切到已有请求的分支时，普通工具沿用该分支最后一次请求的选择，包括空选择。新增工具仍可手动启用。分支恢复逻辑见 [`selection.ts`](../../../../src/harness/session/tools/selection.ts)。

## 执行顺序

同一条模型回复中的工具按调用顺序分组。连续的并行工具可以同时执行，`bash` 和 `powershell` 各自独占一组。前一组全部结束后，下一组才开始审批和执行。例如，三个 `subagent` 后接两条 `bash` 时，三个子代理可以并发运行，随后两条命令依次执行。工具失败不阻止后续组，取消则停止尚未执行的调用。

会话回放和聊天记录假定工具调用 ID 在会话内唯一，不支持跨轮复用 ID。[执行前检查](../../../../src/harness/session/tools/model-calls.ts)只检查当前回复，调用 ID 缺失或重复时拒绝整批调用。截断的回复由 Pi SDK 逐条返回错误。文件修改只在同一并行组内合并诊断。事件转发失败时，等待已启动的调用结束，不再启动下一组。

Codemode 嵌套调用按提交顺序遵循相同规则，使用独立于外层调用的[队列](../../../../src/harness/tools/scheduler.ts)。

## 注册与执行

1. 文件、Shell、网页和子代理工具在各自目录的 `register.ts` 中声明。[`tools/register.ts`](../../../../src/harness/tools/register.ts) 绑定[参数修复](repair.md)和[遥测](../telemetry.md)。
2. [`execution.ts`](../../../../src/harness/session/tools/execution.ts) 将工具和审批绑定到工作区。[`loadout.ts`](../../../../src/harness/session/tools/loadout.ts) 根据本轮选择和可见性准备工具声明与脚本目录。工具提供的长期规则进入[系统提示词](../context/system-prompt.md#工具字段)。
3. 工具返回模型可见的 `content` 和宿主使用的 `details`。支持结构化返回的工具还声明 `outputSchema`。文件工具的版本、错误和输出约定见[文件工具契约](files/contracts.md)。
