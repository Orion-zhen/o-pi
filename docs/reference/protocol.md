# 客户端协议

[`HostConnection`](../../src/protocol/connection.ts) 定义[客户端](client.md)与[交互宿主](host/README.md)之间的接口。两端都依赖 [`src/protocol/`](../../src/protocol/)，协议层不导入两端实现。宿主为每个客户端创建一个实现该接口的 [`AppClient`](../../src/host/client.ts)。

[TUI](tui.md) 在进程内调用，[GUI 通道](gui/architecture.md#连接)负责 Web 和 Desktop 的传输。[远程 worker](remote-worker.md) 与宿主之间另用标准输入输出协议。

## 请求与订阅

| 接口 | 用途 |
| --- | --- |
| [`dispatch(action, sessionId)`](../../src/protocol/actions.ts) | 提交操作，例如打开会话、发送消息、回答审批。 |
| [`query(query, sessionId)`](../../src/protocol/queries.ts) | 读取数据，例如搜索结果、文件预览、完整工具输出。返回类型由 `ClientQueryResults` 按查询名确定。 |
| [`connect(receive, onClose?)`](../../src/protocol/events.ts) | 回放当前状态并订阅 `HostEvent`。返回的 `attend` 上报焦点和通知目标，`close` 结束订阅。 |

操作和查询按目标分组，从校验规则推导类型。全局请求传 `null`。会话请求绑定提交时的 ID，切换会话不会改变已提交请求的目标。文件预览等工作区查询携带 `cwd`，宿主核对它和当前所选会话的工作区是否一致。[GUI 请求入口](../../src/gui/backend/request.ts)先校验 `{ sessionId, value }`，再用操作或查询的 schema 校验 `value`。

会话查询 `systemPrompt`、`usage` 和 `export` 直接返回系统提示词、用量快照和导出文件。`consumeCodexCredit` 是有副作用的操作，返回兑换结果 `outcome`。刷新成功时，同一响应还包含 `usage`。客户端不自动重试兑换。

[对话框](../../src/protocol/dialogs.ts)按 `kind` 区分载荷。选择框提供标签和值，普通和密码输入框提供初始值和占位符，工具与 Shell 审批携带审批详情及当前阶段。

文件补全查询 `files` 返回 `{ label, value }[]`。宿主按工作区的路径规则拆分目录和文件名。`label` 是候选名称，`value` 保留用户输入的目录前缀，目录候选以 `/` 结尾。

客户端通过 `observe` 上报可见性。只在查看详细报告时指定 `report` 为 `sessionStats` 或 `telemetry`。同一会话的多个客户端可分别订阅，宿主按报告类型共用计算，最后一个订阅结束时停止刷新。基础用量、费用和最近一次缓存命中率随会话快照发送。Web 客户端通过 WebSocket 按序发送 `observe`，重连后重新上报当前状态。

## 打开会话

1. 客户端调用 `dispatch({ action: "openSession", path }, null)`。宿主通过 `selected` 告知所选会话的 ID、工作区和历史路径。
2. 加载期间 `snapshot` 可以为 `null`，客户端仍可通过 `dialogs` 接收项目信任询问。就绪后，[会话快照](../../src/protocol/session-snapshot.ts)提供聊天记录、模型、工具和队列等状态。远程连接失败时，已保存的会话可通过 `offlineHistory` 只读浏览。
3. 生成回复时，[宿主](../../src/host/updates/subscribe.ts)通过 `stream` 单独推送正在生成的消息。TUI 按会话 ID 更新 `streamingMessage`，GUI 后端将它合入快照后发送补丁。
