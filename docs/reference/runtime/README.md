# 运行时

Web、Desktop 和 TUI 共用[交互宿主](#交互宿主)。宿主通过 harness 创建和驱动[会话](../session/README.md)。`pi-agent-core` 提供代理循环，`pi-ai` 处理模型协议与认证，`pi-schema` 负责校验。

## 启动与会话装配

| 入口 | 职责 |
| --- | --- |
| [Web](../../../src/web/) | 解析 `opi-web` 参数，启动和关闭独立 Web 服务。参数见 `opi-web --help`。 |
| [Desktop](../../../src/desktop/) | 管理 Electron 窗口、预加载脚本与后台进程，接收工作区或会话打开请求。 |
| [TUI](../../../src/tui/) | `opi` 使用 pi-tui 全屏渲染，在进程内连接会话宿主，处理键盘和鼠标输入。 |
| [GUI](../../../src/gui/) | 通过 HTTP/WebSocket 或 Electron IPC 在 React 界面与会话宿主之间传递操作和状态。 |
| [Harness](../../../src/harness/) | 创建会话，绑定模型、工具和工作区。各模块职责见[参考文档首页](../README.md)。 |
| [远端 worker](../../../src/remote-worker/) | 通过标准输入输出接收工作区操作，在 SSH 主机或 WSL 发行版中执行。 |

1. [`initialize.ts`](../../../src/harness/runtime/initialize.ts) 初始化进程和配置目录。[`withInitialSession`](../../../src/host/startup.ts) 选择工作区，宿主先发布首个会话身份，界面可在会话就绪前处理项目信任。
2. `InteractiveSession.open` 和[子代理](../tools/subagent/execution.md)都调用 [`openWorkspaceSession`](../../../src/harness/runtime/open-session.ts)。它检查会话目录与执行端是否匹配，加载[设置](../workspace/configuration.md)、模型和工作区资源，根据当前分支选择模型，创建 `Agent` 和 `WorkspaceSession`。
3. 会话[装配工具和审批](../tools/README.md#注册与执行)，再由 [`SessionBindings`](../../../src/harness/session/observers.ts) 启动 MCP 和工具服务、发现资源并转发事件。交互会话还会接入提醒和外部应用。

## 模块边界

GUI 和 TUI 复用 `client` 的交互与展示逻辑，通过 `protocol` 定义的操作、查询和事件与 `host` 通信。客户端与宿主分别依赖协议，协议不导入两端实现。宿主直接调用 `harness` 驱动会话，子代理也可独立使用 `harness`。

| 模块 | 职责 |
| --- | --- |
| [`client/`](../../../src/client/) | GUI 和 TUI 共用的草稿、会话列表、搜索和模型选择逻辑。 |
| [`client/chat/`](../../../src/client/chat/) | 根据快照和流式消息组织回复、工具活动与会话树，定位分支和消息。 |
| [`protocol/`](../../../src/protocol/) | 定义 [HostConnection](../../../src/protocol/connection.ts)、操作、查询、事件和快照。操作和查询按目标分组，从校验规则推导类型。 |
| [`host/`](../../../src/host/) | 管理客户端、会话与订阅，打开工作区，调度搜索与刷新，决定资源何时可释放。 |
| [`host/interaction/`](../../../src/host/interaction/) | 处理用户输入和命令，记录输入历史，管理交互任务与取消。 |
| [`host/updates/`](../../../src/host/updates/) | 订阅运行中的会话，推送快照、流式正文、工具进度和统计报告。 |
| [`host/history/`](../../../src/host/history/) | 将历史条目转成协议消息，管理图片和大结果引用。离线 HTML 阅读器也直接复用这部分转换。 |
| [`harness/runtime/`](../../../src/harness/runtime/) | 初始化进程，装配模型、工具、上下文与工作区，运行子代理。 |
| [`harness/session/history/`](../../../src/harness/session/history/) | 读写 JSONL，识别历史归属、建立索引、选择分支、校验和删除历史文件。 |

以[存储管理](../gui/storage.md)为例，[`protocol/storage.ts`](../../../src/protocol/storage.ts) 描述列表、大小和禁用原因，[`host/storage/`](../../../src/host/storage/) 选择扫描范围、核对占用和扫描标识，[`platform/storage/`](../../../src/harness/platform/storage/) 提供路径、文件树检查和删除操作。Desktop 的专属目录沿用相同的文件检查逻辑。

## 交互宿主

| 对象 | 职责 |
| --- | --- |
| [`AppHost`](../../../src/host/app-host.ts) | 管理会话索引、客户端和共享服务 |
| [`AppClient`](../../../src/host/client.ts) | 为一个客户端维护选择、订阅和请求路由 |
| [`HostSession`](../../../src/host/sessions/host-session.ts) | 保留逻辑会话身份与授权，管理加载、离线历史和回收 |
| [`InteractiveSession`](../../../src/host/interaction/interactive-session.ts) | 持有已打开的工作区会话，处理操作、查询、取消和在途任务 |

`HostSession.load()` 让并发请求共用一个启动任务。它先建立对话框和取消信号，再将[交互回调](../../../src/host/sessions/handlers.ts)交给 `InteractiveSession.open()`。就绪后，[subscribeSession](../../../src/host/updates/subscribe.ts) 订阅会话事件。回收时宿主解除订阅并释放交互会话，下一次访问可重新加载。

客户端切换会话时更换订阅。新建、分支和导入创建独立实例。交互会话判断执行、队列及在途任务是否已结束，宿主还检查订阅、占用和待答对话框，再决定能否回收。

`HostSession` 区分未加载、启动、就绪、只读历史和关闭阶段。SSH 连接失败时，已保存的会话直接从宿主文件投影消息和按需加载的载荷，不创建执行实例。就绪会话与离线历史共用图片、工具结果和子会话读取入口。启动阶段直接处理审批、取消与清通知，不等待启动任务。未加载或释放中的会话不会为控制操作创建执行实例。重载时会话先结清嵌套调用、关闭原有 MCP 连接和工具，再按更新后的配置重新装配。

操作类型按全局、工作区、会话导航和会话执行划分。`AppClient` 在请求入口解析目标会话，内部导航方法必须接收确定的会话对象，不回退到当前选择。工作区查询与文件资源授权绑定客户端选中的工作区。没有选中会话时拒绝读取。本机文件读取无需启动会话，SSH 补全和工作区查询占用目标会话的连接直到读取完成。宿主使用 `ssh://别名/规范路径` 标识远程工作区。远程会话的 `cwd` 是宿主会话目录，不能用于访问远端项目文件。

`AppClient` 实现 `HostConnection`。TUI 通过 `connect` 在进程内接收快照和流式事件。Web 与 Desktop 由 [GUI 通道](../gui/architecture.md#连接)处理增量同步。JSONL 导出由宿主完成，GUI 在创建宿主时提供 HTML 导出能力。各入口沿用 `gui.jsonc` 的 `session_cache` 设置。

### 会话搜索

两端共用 [`searchSessions`](../../../src/client/session-search.ts) 处理防抖、分页和取消。客户端在首个请求前生成搜索序号，宿主按序号忽略迟到的请求。每个 `AppClient` 只持有当前搜索任务，新搜索替换旧搜索。`AppHost` 中的搜索服务共享文件并发预算。搜索结果通过查询返回，不写入会话快照或向其他客户端广播。

[`scan-sessions.ts`](../../../src/host/search/scan-sessions.ts) 组织候选和扫描，[`summary-reader.ts`](../../../src/harness/session/history/summary-reader.ts) 封装流式 JSONL 读取，[`match-search-terms.ts`](../../../src/protocol/match-search-terms.ts) 在有界文本窗口中查找关键词，保留 Unicode 码点边界和原文高亮区间。目录摘要复用读取器，只缓存列表元数据。每次搜索重新读取会话索引，先按标题返回命中项，再按需扫描剩余文件的正文。

### 会话交互

`AppClient.dispatch` 确定目标会话，`HostSession.withInteractive` 绑定发起方并在操作期间保留会话，`InteractiveSession.dispatch` 执行操作。若命令返回导航请求，客户端结束对原会话的占用后，沿用按钮的导航路径。

`SessionDialogs` 处理选择、输入和工具审批。会话状态广播给订阅者。面板、编辑器回填、登录提示和下载只发给操作发起方。编辑器根据事件中的 `replace` 替换草稿，或根据 `prepend` 把取回的队列放在草稿前。聊天记录投影和重放只读会话历史。

工具结果在投影时按展示所需字段校验，生成带 `view` 的判别联合和摘要。失败时提取错误信息。不能识别的详情保留原始正文，不进入富展示。`preview` 始终可直接展示。只有大结果附带 `fullId`，供展开时查询完整内容。原始数据检查器排除展示元数据。

对话框使用判别联合。选择框持有带标签的选项值，普通与密码输入框持有初始值和占位符，命令审批持有结构化审批内容。宿主接收对应对象，不通过空参数补齐其他类型的字段。响应值、过期对话框和重复消费在宿主边界校验。

## 交互入口

`SessionSnapshot.inputHistory` 供输入框取回原文。`entries` 保存聊天记录，`contextEntryIds` 标记当前上下文使用的条目。

- 按钮直接提交 [`session-actions.ts`](../../../src/protocol/session-actions.ts) 定义的操作。输入框提交原文和附件，[`input.ts`](../../../src/host/interaction/input.ts) 检查目录、记录输入历史并组装附件。[命令](commands.md)和按钮可触发同一操作，例如 `/name 示例` 和改名按钮都执行 `rename`。
- 普通消息进入 [`WorkspaceSession.prompt`](../session/README.md#输入与队列)。`!` 和 `!!` 交给工作区的 Bash。子代理从任务直接进入会话，跳过交互命令和用户输入历史。
- [`create.ts`](../../../src/host/sessions/create.ts) 处理新建时的偏好继承、分支起点和原文、恢复与导入。会替换当前会话的命令先返回导航请求，调用方释放原会话后再切换当前客户端。

## 工作区与进程

[`HarnessWorkspace`](../../../src/harness/session/workspace.ts) 定义会话需要的工作区能力。[本地](../../../src/harness/runtime/workspace-bindings/local.ts)和[远程](../../../src/harness/runtime/workspace-bindings/remote/session.ts)实现共用 `bindWorkspaceExecution` 和 `workspacePrompt`，分别装配工具与审批、组装提示词。

项目路径使用 `site.cwd(ctx)` 和 `site.paths`。`ctx.cwd` 是会话目录，远程会话的该目录位于宿主。远程客户端把整次工作区操作交给 worker。各工具的执行位置和资源来源见[远程工作区](../workspace/remote.md)。

子代理和 Discord 协调进程共用 [`child/entry.ts`](../../../src/harness/runtime/child/entry.ts) 分流。源码开发时 Bun 运行同目录的 `headless.ts`，单文件程序重启自身。Desktop 复用 `backend.mjs`，子代理运行在 Electron Utility Process 中，协调进程运行在 Electron 的 Node 模式下。子代理通过私有通道接收任务与审批，向父进程报告进度。分发方式见[构建与资源](../development/build.md)。

应用不提供对外 Pi RPC 或 JSON 事件流，也不发现或执行外部扩展。技能和模板作为 Markdown 资源读取。
