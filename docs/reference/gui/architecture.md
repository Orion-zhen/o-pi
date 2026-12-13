# GUI 架构

Web 与 Desktop 共用 React 界面，通过 [GUI 后端](../../../src/gui/backend/)访问[交互宿主](../../../src/host/)。TUI 在进程内直接调用同一套[宿主接口](../runtime/README.md#交互宿主)。

## 连接

Desktop 通过受限 preload 桥接连接 Electron utility process。渲染进程没有 Node 权限。该后端可按 `desktop_web` 配置同时提供 HTTP/WebSocket 服务，与窗口共用一个 `AppHost`。

独立 Web 使用 Bun 后端。浏览器通过同源 HTTP 操作和 WebSocket 订阅连接宿主。WebSocket 分配连接标识，HTTP 请求通过 `X-Opi-Client` 关联，并用 `{ sessionId, value }` 指定目标。

连接标识用于路由，服务免登录。部署方式见[远程访问](../../guides/remote-access.md)。

`connectGuiClient` 将流式更新转为快照补丁，前端连接层还原快照并消费 Web 握手。界面订阅者不接收补丁或握手。绘制帧携带序号并等待确认，背压时合并状态。通知使用独立通道。重连重新建立全量基线，随后只发送变更记录和顺序变化。

工作区文件预览由宿主签发绑定客户端和工作区的令牌。GUI 用客户端标识与令牌构造资源 URL，处理 HTTP 响应和范围请求。

## 模块组织

`src/gui/` 首先按运行边界划分：

| 目录 | 职责 |
| --- | --- |
| `shared/` | GUI 连接、桌面桥接、增量同步与诊断协议，以及界面共用的纯逻辑 |
| `backend/` | Web 服务、请求校验、增量传输、文件响应和离线 HTML 导出 |
| `frontend/` | 浏览器和 Electron 渲染进程共用的 React 应用 |

### 前端

`frontend/` 区分应用组装、基础能力和业务功能：

| 目录 | 职责 |
| --- | --- |
| `reader.tsx` | 离线 HTML 入口，从内嵌会话树读取消息、图片和工具结果 |
| `app/` | 应用组装、布局、侧栏、全局弹窗与欢迎页 |
| `app/settings/` | 设置窗口、分类导航和编辑器组装 |
| `connection/` | 宿主连接、事件订阅、请求、查询上下文和浏览器通知 |
| `diagnostics/` | 前端异常采集、错误边界和诊断展示 |
| `forms/` | 共用配置表单、草稿注册和保存协调 |
| `ui/` | 基础控件、通用交互，以及 `motion/`、`theme/`、`content/`、`media/` 呈现能力 |
| `features/chat/` | `composer/` 输入、`transcript/` 消息流、`messages/` 消息与技能卡片、`tools/` 工具交互与结果 |
| `features/sessions/` | 会话列表、树、草稿、活动与会话设置 |
| `features/workspace/` | 工作区、文件树、Git、LSP 状态与 `preview/` 文件预览 |
| `features/models/` | 模型选择与 `services/` 模型服务配置 |
| `features/auth/` | 认证状态、浏览器授权流程与认证界面 |
| `features/preferences/` | GUI 偏好读取、编辑与应用 |
| `features/modules/` | harness 模块配置编辑器 |
| `features/mcp/`、`features/storage/`、`features/reports/` | MCP 配置、存储管理、统计与用量报告 |

设置窗口只组装编辑器。各编辑器依赖 `forms/`，不依赖设置窗口。Markdown 通过文件链接上下文打开文件和展示工作区图片。聊天内容与离线阅读器共用的查询上下文只提供会话图片和工具结果。消息角色、技能卡片及需要查询宿主的会话图片归聊天模块。

`app/use-gui.ts` 按会话、导航、编辑器、面板、配置、连接和认证组织应用接口，不同时扁平展开和嵌套返回同一组属性。`use-editor.ts` 管理草稿交互和文件引用，`use-session-commands.ts` 绑定会话操作与认证交互，统一通过 `send` 发送并保留操作返回值。各区域声明自己的依赖。

`app/use-host-state.ts` 在事件入口维护当前会话及其快照、草稿、对话框和报告。`features/sessions/session-state.ts` 区分加载、离线和就绪状态。离线会话可以浏览历史，只有就绪会话挂载输入区。会话操作绑定目标 ID，全局历史与工作区导航通过 `GlobalSend` 发送，不附带当前会话 ID。`SessionViews` 按会话保存草稿、附件和阅读位置。宿主不保存草稿副本，替换空会话时通过 `draftFrom` 指示前端继承草稿。入队时分配的消息 ID 只用于区分同文消息，不写入会话历史。

`connection/use-operation.ts` 持有单次操作的空闲、处理中、成功或失败状态，阻止同一操作重复提交。组件读取派生状态，不单独维护处理中标记和错误收尾。卸载使结果回调失效，但不取消已提交的后台任务。成功回调中的程序错误交给全局诊断，不转成请求失败。

`connection/latest-request.ts` 集中管理最新读取的发布与失效，供普通读取、输入补全和界面配置刷新使用。会话搜索在 effect 中调用共享的 `searchSessions`，清理时取消任务。工作区状态按 `cwd` 独立创建，同一路径的合并刷新继续由 `WorkspaceState` 串行调度，不与最新请求策略混用。

配置文件原文用 `null` 表示文件缺失，空字符串表示零字节文件。编辑器只在展示和初始化草稿时使用模板，保存操作的 `original` 保留读取版本，写入前复核外部修改。

模块配置查询返回已校验的默认配置和校验 schema。前端将默认配置与用户覆盖值合并一次，从 schema 提取字段类型、枚举和约束。只有文件不存在时才以 `{}` 初始化草稿。已有文件和编辑中的源码都按原文校验，空文本不能保存或切回表单。控件直接按 schema 和界面元数据渲染，不再转换成另一套控件模型，也不从当前值猜测控件类型。表单的编辑中间态可以保留，但无效草稿不能保存。搜索引擎分组在草稿、保存和运行时加载时按合并后的配置校验，每个引擎在主辅两组中合计出现一次。

配置加载成功后才挂载草稿编辑器。编辑器提交 `clean`、`invalid` 或携带保存函数的 `ready` 计划，不再分别注册脏标记、有效性和可空保存函数。设置协调器从计划计算页面标记与保存可用性，执行时读取最新命令。保存按文件顺序执行，失败项保留草稿，其余项继续提交。关闭后不再发起后续写入。

MCP 源码保留原文，解析结果区分已解析和无效，重复键草稿另标为不可序列化。解析成功不等于字段校验通过，只有字段校验通过且可序列化的修改才产生保存计划。源码编辑器通过新建 CodeMirror `EditorState` 应用外部重置，同时清除撤销历史。

会话折叠记忆通过 `useSyncExternalStore` 订阅，不复制为组件本地状态。默认值在订阅时写入，渲染过程只读取。

### 依赖与文件规则

- `shared/` 不依赖 `backend/`、`frontend/` 或 `src/host/`，包括类型引用。GUI 后端与前端通过共享契约通信，双方不互相导入实现。
- `app/` 组合功能，`features/` 不引用 `app/`。同时组合会话、文件预览和报告的侧栏属于应用层。
- `ui/` 不引用业务模块或连接模块。`forms/` 不引用具体编辑器或应用导航。组件就近声明所需属性，不依赖应用状态总类型。
- 功能之间允许明确、单向的复用。共享会话草稿、模型选择器等能力保留在所属功能，不统一提升到公共层。
- 组件、Hook、逻辑和样式按功能就近放置，不另建全局 `hooks/`、`types/` 或 `utils/`。不强制为目录添加 `index.ts`。
- `@/` 指向 `frontend/`。跨前端模块使用别名，模块内部使用相对路径。跨端代码使用相对路径。

语义配色由 `frontend/ui/theme/palette.ts` 生成，变量映射位于 `frontend/ui/theme/theme.css`。Vite、Vitest、TypeScript 和 `components.json` 的前端路径保持一致。

## 模型上下文

请求上下文通过 `buildSessionProjection()` 读取，应用 `context_edit`。聊天历史通过 `buildContextEntries()` 读取原始条目。

模型目录由会话的 `WorkspaceModels` 管理。宿主在启动和打开模型管理时共享目录刷新，登录后单独刷新对应服务。会话统计按实际响应模型归集用量。图片生成和分类属于独立模型类型，通过 Codemode 的原生 `models` API 使用。

测试方法见[运行时测试](../development/testing.md)。
