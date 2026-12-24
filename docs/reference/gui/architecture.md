# GUI 架构

[Web](../web.md) 在浏览器与服务之间使用 HTTP 和 WebSocket，[Desktop](../desktop.md) 通过预加载脚本和 Electron IPC 连接后台进程。两个入口共用 React 界面与 [GUI 后端](../../../src/gui/backend/)。[TUI](../tui.md) 直接调用[宿主接口](../protocol.md)。

## 连接

[`connectGuiClient`](../../../src/gui/backend/channel.ts) 接收宿主事件。纯流式更新只比较正文，不复制或遍历整份快照。Web 和 Android 共用 `connectGuiPage` 分派确认、焦点和观察消息。首次连接或重连时发送完整状态，随后发送快照补丁、列表变更和顺序变化。[前端连接层](../../../src/gui/frontend/connection/)处理 Web 握手并还原状态，界面订阅者直接使用还原后的数据。

绘制帧带序号，最多同时有 4 帧等待确认。达到上限后，后端合并状态，收到确认再继续推送。系统通知走独立通道。工作区文件预览使用宿主签发的令牌，详见[资源传输](workspace.md#资源传输)。

## 模块组织

| 目录 | 职责 |
| --- | --- |
| [`shared/`](../../../src/gui/shared/) | GUI 传输协议、桌面与 Android 桥接、增量同步、诊断和共用的纯逻辑 |
| [`backend/`](../../../src/gui/backend/) | Web 服务、请求校验、增量传输、文件响应和离线 HTML 导出 |
| [`frontend/`](../../../src/gui/frontend/) | 浏览器和 Electron 渲染进程共用的 React 应用，含离线阅读器入口 `reader.tsx` |

### 前端

| 位置 | 职责 |
| --- | --- |
| [`app/`](../../../src/gui/frontend/app/) | 组装应用界面，协调跨区域状态和交互 |
| `connection/`、`diagnostics/` | 宿主请求与订阅、浏览器通知、异常采集与错误边界 |
| [`ui/`](../../../src/gui/frontend/ui/) | 跨功能复用的界面组件、交互和视觉样式 |
| `forms/` | 配置表单、草稿注册与保存协调 |
| `features/chat/`、`features/sessions/` | 输入框、消息流、工具与技能卡片、会话列表、树、草稿与活动 |
| `features/workspace/`、`features/ssh/` | 文件树、Git、LSP 状态、文件预览与 SSH 配置 |
| `features/models/`、`features/auth/` | 模型选择、模型服务配置、认证状态与授权流程 |
| `features/preferences/`、`features/modules/`、`features/mcp/` | GUI 偏好、运行时模块和 MCP 编辑器 |
| `features/storage/`、`features/reports/` | 存储管理、统计与用量报告 |

聊天区和离线阅读器共用[客户端逻辑](../client.md)与消息组件。两者的查询上下文只提供会话图片和工具结果。Markdown 通过文件链接上下文打开文件和展示工作区图片。

### 应用组装

`app/app.tsx` 组合界面区域，协调遮挡和焦点恢复。`app/use-gui.ts` 连接宿主状态与各区域的操作。区域内部的组件、交互逻辑和样式放在一起。

| `app/` 下的目录 | 职责 |
| --- | --- |
| `layout/` | 视口、多栏布局、尺寸调整、侧滑和键盘导航 |
| `session/` | 接收宿主事件、绑定会话命令、管理草稿交互和文件引用 |
| `sidebar/` | 左栏的工作区选择、会话历史、文件区和工具按钮 |
| `conversation/`、`welcome/` | 对话区组装工具栏、消息流和输入框。欢迎页提供起始操作和入场动效 |
| `inspector/` | 右栏的会话树、报告、文件预览和子会话 |
| `panels/`、`settings/` | 应用打开的功能面板。设置窗口单独管理导航和编辑器组装 |
| `dialogs/` | 响应宿主发来的选择、输入和审批请求 |
| `platform/` | 处理桌面端和 Android 的平台命令 |

### 共享界面

| `ui/` 下的目录 | 职责 |
| --- | --- |
| `controls/` | 按钮、输入、选择和切换控件，统一控件尺寸 |
| `floating/` | 悬停提示、弹出层、下拉菜单及下拉列表共用样式 |
| `dialogs/` | 对话框、面板弹窗与抽屉 |
| `layout/` | 折叠与展开状态、拖动调宽、文本溢出检测 |
| `lists/` | 滚动、虚拟列表、键盘导航与行操作菜单 |
| `feedback/` | 提示、通知、操作确认、高亮与倒计时 |
| `icons/` | 图标形状、文件图标与用量环 |
| `platform/` | 输入方式、剪贴板、原生复制菜单、下载与外链导航 |
| `content/`、`media/` | Markdown、代码、公式与图表渲染，以及图片预览与缩放 |
| `motion/`、`theme/` | 动效组件与过渡参数，语义配色与主题样式 |

## 会话与请求

- [`use-gui.ts`](../../../src/gui/frontend/app/use-gui.ts) 按会话、导航、编辑器、面板、配置、连接和认证组织接口。`use-editor.ts` 管理草稿交互与文件引用，`use-session-commands.ts` 通过 `send` 提交会话操作并保留返回值。全局历史和工作区导航不附带当前会话 ID。
- [`use-host-state.ts`](../../../src/gui/frontend/app/session/use-host-state.ts) 在事件入口维护会话、快照、对话框和报告。`SessionViews` 按会话保存草稿、附件与阅读位置。替换空会话时，宿主通过 `draftFrom` 指示前端继承草稿。删除会话时，先用路径补全会话 ID，再统一清理活动、已读记录和通知。
- [`Sidebar`](../../../src/gui/frontend/app/sidebar/sidebar.tsx) 管理历史刷新、搜索和文件区布局。关闭移动端抽屉保留这些状态，切换工作区重置搜索和布局。
- [`useConversation`](../../../src/gui/frontend/app/conversation/use-conversation.ts) 管理消息定位、阅读位置和已读判断。离线时可浏览历史，只有就绪会话挂载输入区。
- [`useInspector`](../../../src/gui/frontend/app/inspector/use-inspector.ts) 根据会话、文件预览和子会话决定右栏内容与报告订阅。临时打开文件或子会话时，保留上次选择的会话标签。
- 入队消息的 ID 用来区分内容相同的消息，不写入历史。会话折叠状态按键通过 `useSyncExternalStore` 订阅，订阅时写入默认值，渲染时只读。历史工具组首次展开时挂载，定位消息时先展开所属工具组。
- [流式 Markdown](../../../src/gui/frontend/ui/content/streaming-markdown.ts) 复用已结束的顶层块，保留新增内容在全文中的位置。正文改写或出现链接、脚注定义时重新解析全文。
- [`use-operation.ts`](../../../src/gui/frontend/connection/use-operation.ts) 维护单次操作状态并阻止重复提交。卸载后不再调用结果回调，后台任务继续。成功回调自身抛出的错误交给[全局诊断](diagnostics.md)。
- [`latest-request.ts`](../../../src/client/latest-request.ts) 只发布最新读取、输入补全和配置刷新结果。[会话搜索](../host/history.md#历史搜索)在 effect 清理时取消。`WorkspaceState` 按 `cwd` 合并刷新，同一路径串行执行。

## 配置编辑器

[设置窗口](../../../src/gui/frontend/app/settings/)只组装编辑器。各编辑器依赖 [`forms/`](../../../src/gui/frontend/forms/)，配置加载成功后才挂载草稿。文件缺失用 `null` 表示，零字节文件用空字符串表示。模板只用于展示和初始化，保存时用 `original` 复核外部修改。

模块配置查询返回已校验的默认值和 schema。[模块草稿](../../../src/gui/frontend/features/modules/module-draft.ts)用 [`mergeConfigValues`](../../../src/harness/config/values.ts) 合并默认值与用户覆盖，表单从 schema 读取字段类型、枚举与约束。仅缺失文件以 `{}` 初始化，已有文件和源码草稿按原文校验。空文本不能保存或切回表单。

网页工具草稿通过 schema 校验后，对合并值执行[运行时校验](../../../src/harness/tools/web/config-validation.ts)。前端将配置错误转为中文提示，不把规范化后的域名写回草稿。搜索引擎控件独立检查分组，其他字段出错时也不会展示残缺的列表。分组无效时，表单只在分组处提示一次，仍可重置。

编辑器提交 `clean`、`invalid` 或带保存函数的 `ready` 状态。协调器按挂载顺序登记编辑器，只在脏页标记或保存条件变化时更新界面。保存时依次调用最新的保存函数。某项失败时保留该草稿，继续提交其余项。关闭后停止发起新写入。

MCP 编辑器保留源码。字段校验通过且可序列化的修改才能保存，重复键会阻止序列化。保存成功后，以已校验的原文和配置值作为新基准。外部重置通过新建 CodeMirror `EditorState` 应用，同时清除撤销历史。

## 依赖与文件规则

- `shared/` 不依赖 `backend/`、`frontend/` 或 `src/host/`，包括类型引用。前后端通过共享契约通信，双方不互相导入实现。
- `app/` 组合功能，`features/` 不引用 `app/`。跨功能复用保持单向。共享草稿、模型选择器等保留在所属功能。
- `ui/` 不引用业务或连接模块。`forms/` 不引用具体编辑器或应用导航。组件就近声明所需属性。
- 组件、Hook、逻辑和样式按功能就近放置，不另建全局 `hooks/`、`types/` 或 `utils/`。目录无需统一添加 `index.ts`。
- `@/` 指向 `frontend/`。跨前端模块使用别名，模块内部和跨端代码使用相对路径。Vite、Vitest、TypeScript 和 `components.json` 保持一致。

语义配色由 [`palette.ts`](../../../src/gui/frontend/ui/theme/palette.ts) 生成，变量映射见 [`theme.css`](../../../src/gui/frontend/ui/theme/theme.css)。另见[设计规范](design.md)和[界面测试](../development/testing.md#web-界面)。
