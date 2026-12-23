# 交互宿主

Web、Desktop 和 TUI 通过[客户端协议](../protocol.md)访问宿主。每个客户端独立选择会话，同一宿主内的多个客户端可同时查看和操作同一个会话。

[命令索引](commands.md) · [历史与搜索](history.md) · [存储管理](storage.md)

| 对象 | 职责 |
| --- | --- |
| [`AppHost`](../../../src/host/app-host.ts) | 管理客户端、会话索引、搜索和共享服务，调度实例回收 |
| [`AppClient`](../../../src/host/client.ts) | 实现 `HostConnection`，维护一个客户端的选择与订阅，路由请求 |
| [`HostSession`](../../../src/host/sessions/host-session.ts) | 保留会话身份和授权，按需加载执行实例或只读历史 |
| [`InteractiveSession`](../../../src/host/interaction/interactive-session.ts) | 持有已打开的工作区会话，处理操作、查询、在途任务与取消 |

## 加载会话

1. `AppHost.start` 通过 [`withWorkspaceLocation`](../../../src/host/workspace/open.ts) 解析启动工作区。宿主先发布会话身份，让客户端能在加载期间回答[项目信任](../harness/configuration.md#项目信任)询问。
2. 并发的 `HostSession.load()` 共用一个启动任务。宿主建立对话框和取消信号，通过[交互回调](../../../src/host/sessions/handlers.ts)接入界面，再由 `InteractiveSession.open()` 调用[运行时](../harness/README.md#会话装配)创建会话。
3. 就绪后，[`subscribeSession`](../../../src/host/updates/subscribe.ts) 推送快照、流式正文、工具进度和统计报告。SSH 或 WSL 连接失败时，已保存的会话可从宿主文件加载[只读历史](history.md#聊天记录)，无需启动执行实例。

启动期间可直接响应审批、取消和清除通知。未加载或正在释放的会话不会为这些操作新建实例。`/reload` 等待嵌套调用结束，关闭旧 MCP 连接和工具，再按更新后的配置重新装配。

## 交互入口

`AppClient.dispatch` 确定目标会话，`HostSession.withInteractive` 记录发起方并在操作期间保留实例，`InteractiveSession.dispatch` 执行操作。切换会话只改变该客户端的订阅，已提交的任务继续执行。

- 输入框提交原文和附件。[`input.ts`](../../../src/host/interaction/input.ts) 检查目录，记录输入历史并组装附件。`SessionSnapshot.inputHistory` 只记录当前工作区的输入原文，打开或导入会话时不会从聊天正文补录。普通消息、技能调用和模板进入 [`WorkspaceSession.prompt`](../harness/session.md#输入与队列)，`!` 和 `!!` 交给工作区的 Bash。
- GUI 按钮和 [TUI 本地命令](commands.md#tui-专用)直接提交[结构化操作](../../../src/protocol/actions.ts)。例如点击会话标题改名和在终端输入 `/name 示例` 都提交 `rename`。宿主只解析运行时提供的通用命令。命令处理器抛出的错误只返回给发起方。
- [`create.ts`](../../../src/host/sessions/create.ts) 处理新建、分支、复制和导入。同工作区新建会话只继承模型、思考等级和请求档位。分支从选中的用户消息之前开始，原文返回输入框。
- `AppHost` 串行提交导入、复制、改名和删除。移除工作区时，宿主扫描历史后再次检查启动目录、各客户端的选择和活动任务，再预留待删除会话。预留期间拒绝向该工作区写入副本或登记新会话。
- 工作区查询与文件资源授权绑定当前选中的工作区。未选择会话时拒绝读取。本地文件读取无需加载执行实例，远程补全和文件查询会保留连接直到读取结束。

[`SessionDialogs`](../../../src/host/sessions/dialogs.ts) 处理选择、普通或密码输入和工具审批，校验响应值并拒绝过期或重复答复。会话状态广播给订阅者。编辑器回填和登录提示只发给操作发起方。客户端切换会话后仍接收带会话 ID 的草稿更新和已请求的导出文件，但不再打开原会话的面板。

## 实例回收

三个应用入口共用 [`gui.jsonc`](../gui/configuration.md#宿主设置) 的 `session_cache`。默认每 60 秒扫描一次，保留最近使用的 3 个超时且可释放的实例。

- `idle_seconds` 同时控制空闲门槛和扫描间隔。仍有订阅、操作占用、任务、排队消息、待答对话框或后台命名时保留实例。
- `idle_limit` 只计算达到空闲门槛且可释放的实例。设为 `0` 也要等到超时才会释放。
- 回收解除订阅并释放执行资源，保留会话文件和当前宿主内的授权。再次访问时重新加载历史。

在 GUI 保存策略后重设计时器。直接编辑文件后需重启或在 GUI 重新保存。启动配置无效时使用默认策略。关闭宿主时取消任务并等待必要写入。
