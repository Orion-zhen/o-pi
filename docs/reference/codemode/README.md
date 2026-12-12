# Codemode

Web 和 Desktop 共用脚本工具声明和目录生成逻辑。Codemode 默认关闭，开启后固定使用 `only` 模式。脚本接口见[脚本参考](scripts.md)。

## 启用

在 `~/.pi/agent/configs/tools.jsonc` 中加入：

```json
{ "default_tools": ["+codemode"] }
```

也可使用 `/tools`。新会话读取默认值，已有会话恢复当前分支的工具选择。

开启后，已列入脚本目录的普通工具通过脚本调用，model-only 工具仍由模型直接调用。关闭后恢复普通声明并保留其他工具选择。

`codemode` 和 `deferred` 暴露的工具即使未勾选，仍可被脚本调用。隐藏工具不可发现或调用。

## 工具发现

普通模式下，仍有间接 MCP 服务等待发现，或有可声明但尚未加载的延迟工具时，模型可用 `tool_search` 搜索。原生搜索采用 BM25，默认最多加载 8 个。候选全部加载或隐藏后，后续请求不再声明搜索工具。

脚本中用 `return await api("工具名或命名空间")` 查询签名，用 `return await api({ query: "关键词" })` 搜索。这两种查询都不会改变工具选择。

每次开始请求时，会话在系统指令的 `codemode` 段列出工具和命名空间。`codemode.inline_budget` 默认是 `0`。only 模式把原本直接提供的工具移入目录时，始终保留签名和使用规则，不受这项预算限制。生成目录后才就绪的直接工具可在本轮直接调用。

原生 `models` API 支持分类和图片生成。`models.generateImages(model, context, { aspectRatio, size })` 可指定宽高比和分辨率，支持的值取决于模型。检查 `stopReason` 后用 `image()` 展示返回的图片。

检查工具存在性使用 `"name" in tools`，访问缺失成员会抛错。

## 结果

| 工具 | 脚本返回 |
| --- | --- |
| bash、powershell | output、status、exit_code、wall_time_seconds、truncated、capture_complete，可含 full_output_path 或 full_output_error，以及 shell_exit_after_seconds |
| find | matches、total_matches、truncated，可含 scope_errors |
| grep | regions、truncated，可含 scope_errors |
| websearch | results，包含 title、url、snippet |
| read | 文本字符串，或图片、PDF 对象 |

Shell 原始文本最多 1 MiB，超限保留头尾。非零退出、超时和取消通过字段表示，脚本检查 status 与 exit_code。审批拒绝或没有结构化结果的失败会拒绝 Promise。

read 图片可传给 `image()` 或 `models.classify()`，PDF 从 content 中选择图片块。图片 Base64 应通过图片接口传递。

skill 和 subagent 为 model-only，需由模型直接调用。

## MCP

MCP 的 `codemode` 和 `deferred` 暴露方式不自动切换会话模式。普通模式由 `tool_search` 加载可声明的工具。脚本模式用 `api("服务名")` 查看服务说明和工具。参数名不被模型提供方接受的工具只能通过脚本调用。

GUI 会话直接管理服务连接、等待、认证和取消。配置和可见性见 [MCP](../mcp/README.md)。

## 执行与展示

嵌套调用与直接调用经过同一套参数校验、审批和结果处理。QuickJS 限制脚本环境，宿主工具继续使用进程的文件、网络与执行权限。`models.*` 使用模型运行时，不经过工具审批。

GUI 按父子关系展示调用，保留手动展开状态。已完成子调用从工具结果的 `nestedCalls` 恢复，成功写入的 diff 另存界面专用会话条目。

遥测记录 parent_call_id，费用读取父结果汇总。嵌套记录的耗时可能含排队和审批，应与工具 execute 耗时分开使用。

## 打包与验证

Web 单文件内嵌 `pi-codemode` worker 和 `quickjs-wasi` 的 WASM。Web 目录包和 Desktop 分发独立 worker 与 WASM。脚本可用 `await tools.read({path: "opi://docs/reference/codemode/scripts.md"})` 读取随包参考，前提是已启用 `read`。MCP 发现与图片转交用例位于 `tests/gui/host/session/mcp-discovery.test.ts`，GUI 交互位于 `tests/gui/frontend/features/chat/tools/codemode.e2e.ts`。

性能比较应采集实际请求中的工具声明与结果，注册定义估算无法代表 Codemode 最终目录成本。
