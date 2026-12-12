# 工具

`/tools` 控制会话选择哪些工具。模型能否直接调用某个工具，还取决于工具的暴露方式和 Codemode 状态。调用能否执行由[审批](approval/README.md)和工作区策略决定。

| 工具 | 接口与行为 |
| --- | --- |
| [文件](files/README.md) | [find](files/find.md)、[grep](files/grep.md)、[read](files/read.md)、[write](files/write.md)、[edit](files/edit.md) |
| [Shell](shell.md) | `bash`、`powershell` 的执行环境、超时、输出和日志 |
| [网页](web/README.md) | [websearch](web/websearch.md)、[webfetch](web/webfetch.md)、[网络与 Cookie](web/network.md) |
| [技能](../context/skills.md) | `skill` 按名称加载正文，在当前分支授权 `skill://` 资源 |
| [子代理](subagent/README.md) | `subagent` 委派任务，可选用预设，见[执行与返回](subagent/execution.md) |
| [MCP](mcp.md) | 服务配置、认证、工具暴露和会话开关 |
| [Codemode](codemode/README.md) | 工具发现、[脚本接口](codemode/scripts.md)与结构化结果，默认关闭 |

## 工具选择

新会话从 [`tools.jsonc`](../../../agent/defaults/tools.jsonc) 的 `default_tools` 取得默认值。`/tools` 可临时调整当前选择。保存时只更新目标文件的 `default_tools`，不改动其他字段。操作示例见[配置指南](../../guides/configuration.md#选择默认工具)。

| 工作区 | 默认值来源 | GUI 保存位置 |
| --- | --- | --- |
| 本地 | 随包预设、用户配置、受信任项目配置依次生效 | 用户 `configs/tools.jsonc` |
| [SSH 或 WSL](../workspace/remote.md) | 远端平台的随包预设，受信任项目可覆盖。不读取两端的用户工具选择 | 远端项目 `.pi/configs/tools.jsonc`，未信任时不能保存 |

- 省略 `default_tools` 时继承上一层。显式工具名列表替换普通工具集合，再应用 `+name` 和 `-name`。只写增减项时，在继承的集合上增减。
- 用户空列表清空普通工具。本地项目空列表继承用户选择。
- `$shell` 按工作区平台展开为 `shell.windows` 或 `shell.other`。`+$shell` 和 `-$shell` 分别添加和移除平台默认 Shell。Windows 默认启用 `powershell`，Linux 和 macOS 默认启用 `bash`。各平台都可以在 `PATH` 中有 `pwsh` 或 `powershell` 时启用 `powershell`。保存时保留占位符和显式选择的工具名。
- `tool_search` 随[候选工具](codemode/README.md#工具发现)自动管理，不作为普通工具保存。已有的 `+tool_search` 或 `-tool_search` 策略会保留。保存空选择并保留策略时，列表以 `"read", "-read"` 开头，抵消后为空，避免只有增减项时继承默认工具。

`/reload` 保留重载前的选择，即使尚未发送请求。保存按钮比较当前选择与写入目标的默认值，重载不会把未保存的选择当作默认值。切换模型不改变选择。

重新打开会话或切到已有请求的分支时，普通工具沿用该分支最后一次请求的选择，包括空选择。新增工具仍可手动启用。分支恢复逻辑见 [`selection.ts`](../../../src/harness/tools/defaults/selection.ts)。

## 注册与执行

1. 文件、Shell、网页和子代理工具在各自目录的 `register.ts` 中声明。[`tools/register.ts`](../../../src/harness/tools/register.ts) 绑定[参数修复](repair.md)和[遥测](../observability/telemetry.md)。
2. [`execution.ts`](../../../src/harness/session/tools/execution.ts) 将工具和审批绑定到工作区。[`loadout.ts`](../../../src/harness/session/tools/loadout.ts) 根据本轮选择和可见性准备工具声明与脚本目录。工具提供的长期规则进入[系统提示词](../context/system-prompt.md#工具字段)。
3. 工具返回模型可见的 `content` 和宿主使用的 `details`。支持结构化返回的工具还声明 `outputSchema`。文件工具的版本、错误和输出约定见[文件工具契约](files/contracts.md)。
