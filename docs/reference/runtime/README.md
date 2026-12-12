# 运行时

Web、Desktop 和 TUI 共用 harness 的[交互宿主](#交互宿主)和[会话运行时](../session/README.md)。`pi-agent-core` 提供代理循环，`pi-ai` 处理模型协议与认证，`pi-schema` 负责校验。

## 启动与会话装配

| 入口 | 职责 |
| --- | --- |
| [Web](../../../src/web/) | 解析 `opi-web` 参数，启动和关闭独立 Web 服务。参数见 `opi-web --help`。 |
| [Desktop](../../../src/desktop/) | 管理 Electron 窗口、预加载脚本与后台进程，接收工作区或会话打开请求。 |
| [TUI](../../../src/tui/) | `opi` 使用 pi-tui 全屏渲染，在进程内连接会话宿主，处理键盘和鼠标输入。 |
| [GUI](../../../src/gui/) | 通过 HTTP/WebSocket 或 Electron IPC 在 React 界面与会话宿主之间传递操作和状态。 |
| [Harness](../../../src/harness/) | 创建会话，绑定模型、工具和工作区。各模块职责见[参考文档首页](../README.md)。 |
| [远端 worker](../../../src/remote-worker/) | 通过标准输入输出接收工作区操作，在 SSH 主机或 WSL 发行版中执行。 |

1. [`initialize.ts`](../../../src/harness/runtime/initialize.ts) 初始化进程和配置目录。[`startApplication`](../../../src/harness/runtime/application.ts) 选择工作区并发布首个会话身份，界面可在会话就绪前处理项目信任。
2. `InteractiveSession.open` 和[子代理](../tools/subagent/execution.md)都调用 [`openWorkspaceSession`](../../../src/harness/runtime/open-session.ts)。它检查会话目录与执行端是否匹配，加载[设置](../workspace/configuration.md)、模型和工作区资源，根据当前分支选择模型，创建 `Agent` 和 `WorkspaceSession`。
3. 会话[装配工具和审批](../tools/README.md#注册与执行)，再由 [`SessionBindings`](../../../src/harness/session/observers.ts) 启动 MCP 和工具服务、发现资源并转发事件。交互会话还会接入提醒和外部应用。

## 交互宿主

GUI 和 TUI 都依赖 harness。[`runtime/host/`](../../../src/harness/runtime/host/) 管理会话和客户端。[`runtime/presentation/`](../../../src/harness/runtime/presentation/) 定义操作、查询、状态与事件，共享消息投影、会话树、模型目录和草稿编辑规则。两端互不导入，harness 也不依赖任何界面。

| 对象 | 职责 |
| --- | --- |
| `AppHost` | 会话索引、共享服务和资源管理 |
| `HostSession` | 逻辑会话身份、授权和执行实例归属 |
| `ExecutionContext` | 启动与执行共用的审批、取消和客户端交互通道 |
| `SessionExecution` | 绑定 `InteractiveSession`，路由客户端事件，投影快照、流式消息和按需读取的载荷 |
| `AppClient` | 客户端导航、订阅和操作路由 |

`AppHost.start()` 通过 `startApplication` 选择工作区和首个会话。首次打开和回收后重建时，`SessionExecution.create` 将 `ExecutionContext.presentation()` 和取消信号交给 `InteractiveSession.open`。

客户端切换会话时更换订阅。新建、分支和导入创建独立实例。交互会话判断执行、队列及在途任务是否已结束，宿主还检查订阅、占用和待答对话框，再决定能否回收。

`HostSession` 区分未加载、启动、就绪、只读历史和关闭阶段。SSH 连接失败时，已保存的会话直接从宿主文件投影消息和按需加载的载荷，不创建执行实例。就绪会话与离线历史共用图片、工具结果和子会话读取入口。启动阶段直接处理审批、取消与清通知，不等待启动任务。未加载或释放中的会话不会为控制操作创建执行实例。重载时会话先结清嵌套调用、关闭原有 MCP 连接和工具，再按更新后的配置重新装配。

操作类型按全局、工作区、会话导航和会话执行划分。`AppClient` 在请求入口解析目标会话，内部导航方法必须接收确定的会话对象，不回退到当前选择。工作区查询与文件资源授权绑定客户端选中的工作区。没有选中会话时拒绝读取。本机文件读取无需启动会话，SSH 补全和工作区查询占用目标会话的连接直到读取完成。宿主使用 `ssh://别名/规范路径` 标识远程工作区。远程会话的 `cwd` 是宿主会话目录，不能用于访问远端项目文件。

TUI 通过 `AppClient.connect` 在进程内接收快照和流式事件。Web 与 Desktop 由 [GUI 通道](../gui/architecture.md#连接)处理增量同步。JSONL 导出由宿主完成，GUI 在创建宿主时提供 HTML 导出能力。各入口沿用 `gui.jsonc` 的 `session_cache` 设置。

### 会话搜索

两端共用 `searchSessions` 处理防抖、分页和取消。客户端在首个请求前生成搜索序号，宿主按序号忽略迟到的请求。每个 `AppClient` 只持有当前搜索任务，新搜索替换旧搜索。`AppHost` 中的搜索服务共享文件并发预算。搜索结果通过查询返回，不写入会话快照或向其他客户端广播。

`host/catalog/session-search.ts` 组织候选和扫描，`src/harness/session/history/summary-reader.ts` 封装流式 JSONL 读取，`search-matcher.ts` 在有界文本窗口中查找关键词，保留 Unicode 码点边界和原文高亮区间。目录摘要复用读取器，只缓存列表元数据。每次搜索重新读取会话索引，先按标题返回命中项，再按需扫描剩余文件的正文。

### 会话交互

`AppClient.dispatch` 确定目标会话，`HostSession.use` 绑定发起方，`SessionExecution.dispatch` 把会话操作交给 `InteractiveSession.dispatch`。若命令返回导航请求，客户端结束对原会话的占用后，沿用按钮的导航路径。

`SessionDialogs` 处理选择、输入和工具审批。会话状态广播给订阅者。面板、编辑器回填、登录提示和下载只发给操作发起方。编辑器根据事件中的 `replace` 替换草稿，或根据 `prepend` 把取回的队列放在草稿前。聊天记录投影和重放只读会话历史。

工具结果在投影时按展示所需字段校验，生成带 `view` 的判别联合和摘要。失败时提取错误信息。不能识别的详情保留原始正文，不进入富展示。`preview` 始终可直接展示。只有大结果附带 `fullId`，供展开时查询完整内容。原始数据检查器排除展示元数据。

对话框使用判别联合。选择框持有带标签的选项值，普通与密码输入框持有初始值和占位符，命令审批持有结构化审批内容。宿主接收对应对象，不通过空参数补齐其他类型的字段。响应值、过期对话框和重复消费在宿主边界校验。

## 交互入口

界面通过 `InteractivePresentation` 接收提问、审批、编辑器更新、视图和导出请求。启动期间可通过 `InteractionLifetime` 取消等待。会话就绪后，界面将操作交给 [`InteractiveSession.dispatch`](../../../src/harness/runtime/interactive/session.ts)。

- 按钮直接提交 [`actions.ts`](../../../src/harness/runtime/interactive/actions.ts) 定义的操作。输入框提交原文和附件，[`input.ts`](../../../src/harness/runtime/interactive/input.ts) 检查目录、记录输入历史并组装附件。[命令](commands.md)和按钮可触发同一操作，例如 `/name 示例` 和改名按钮都执行 `rename`。
- 普通消息进入 [`WorkspaceSession.prompt`](../session/README.md#输入与队列)。`!` 和 `!!` 交给工作区的 Bash。子代理从任务直接进入会话，跳过交互命令和用户输入历史。
- [`navigation.ts`](../../../src/harness/runtime/navigation.ts) 处理新建时的偏好继承、分支起点和原文、恢复与导入。会替换当前会话的命令先返回导航请求，调用方释放原会话后再切换当前客户端。

## 工作区与进程

[`HarnessWorkspace`](../../../src/harness/session/workspace.ts) 定义会话需要的工作区能力。[本地](../../../src/harness/runtime/workspace-bindings/local.ts)和[远程](../../../src/harness/runtime/workspace-bindings/remote/session.ts)实现共用 `bindWorkspaceExecution` 和 `workspacePrompt`，分别装配工具与审批、组装提示词。

项目路径使用 `site.cwd(ctx)` 和 `site.paths`。`ctx.cwd` 是会话目录，远程会话的该目录位于宿主。远程客户端把整次工作区操作交给 worker。各工具的执行位置和资源来源见[远程工作区](../workspace/remote.md)。

子代理和 Discord 协调进程共用 [`child/entry.ts`](../../../src/harness/runtime/child/entry.ts) 分流。源码开发时 Bun 运行同目录的 `headless.ts`，单文件程序重启自身。Desktop 复用 `backend.mjs`，子代理运行在 Electron Utility Process 中，协调进程运行在 Electron 的 Node 模式下。子代理通过私有通道接收任务与审批，向父进程报告进度。分发方式见[构建与资源](../development/build.md)。

应用不提供对外 Pi RPC 或 JSON 事件流，也不发现或执行外部扩展。技能和模板作为 Markdown 资源读取。
