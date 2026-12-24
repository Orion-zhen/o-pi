# 客户端共享逻辑

[GUI](gui/architecture.md) 和 [TUI](tui.md) 使用 [`src/client/`](../../src/client/) 将[宿主协议](protocol.md)中的数据整理成会话列表、聊天记录和可选项。各界面自行处理输入、布局与渲染。

## 从历史到回复

[`locateTranscript`](../../src/client/chat/locate.ts) 按 `contextEntryIds` 从 `entries` 取出当前上下文。预览旧分支或已压缩消息时，它沿目标条目的 `parentId` 回溯，[会话](harness/session.md)的活动分支保持不变。

[`prepareTranscript`](../../src/client/chat/replies.ts) 按用户消息组织回复。流式更新只重建最后一组。工具调用通过 `toolCallId` 关联实时进度和最终结果。Bash 执行、压缩摘要、分支摘要和可见的技能加载消息单独展示。

[会话树](../../src/client/chat/session-tree.ts)按父子关系组织全部分支。隐藏条目的子节点挂在最近的可见祖先下。

## 列表与输入

- [会话列表](../../src/client/session-list.ts)按文件路径合并当前工作区的历史摘要和活动状态。尚未落盘的会话用 ID 标识，列表按修改时间倒序排列。[搜索](../../src/client/session-search.ts)等待输入停顿 250 毫秒后逐页请求，取消时停止接收旧结果。扫描规则见[宿主历史与搜索](host/history.md)。
- [草稿](../../src/client/draft.ts)按 `editor` 事件的 `mode` 更新。`replace` 替换正文，`prepend` 将取回的消息放在已有正文之前。[文件引用](../../src/client/file-reference.ts)为含空格的路径添加引号，补全目录时保留后续输入位置。
- [模型目录](../../src/client/model-catalog.ts)以 `provider/id` 为键，管理列表按 `scopedModels` 原始顺序保留并统计不可用项，快速切换只使用可用项。搜索优先匹配完整标识，再匹配模型 ID 或名称，随后是前缀和包含匹配。
