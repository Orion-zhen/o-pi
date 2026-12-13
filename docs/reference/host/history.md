# 历史与搜索

[运行时](../harness/session.md#请求与历史回放)负责 JSONL 的读写与模型上下文回放。宿主读取同一份历史，为客户端提供列表、搜索和聊天记录。浏览和搜索历史都不会修改会话分支。

## 列表与刷新

宿主从用户目录的 `sessions/` 读取本地历史，从 `ssh-workspaces/` 读取 SSH 历史，Windows 宿主还读取 `wsl-workspaces/`。枚举[远程历史](../remote-worker.md#会话与输入路径)无需连接远端。含会话文件的目录缺少对应的 `.pi/ssh-target.json` 或 `.pi/wsl-target.json` 时，刷新会报错。

[`SessionCatalog`](../../../src/host/catalog/session-catalog.ts) 每次刷新都从磁盘[读取索引](../../../src/harness/session/history/catalog.ts)，已发布的列表只供界面重放。列表只解析各客户端当前工作区的摘要，其他工作区只读文件头。[存储管理](storage.md)单独读取全部摘要。

- 启动目录、各客户端选中的工作区和有任务的工作区置顶并标为占用。任务状态变化时，宿主根据上次读取的目录信息更新列表，不重新扫描历史。
- [目录监听](../../../src/host/catalog/session-watch.ts)将 100 毫秒内的变更合并为一次刷新。读取期间收到变更再读一轮。目录删除、重建或替换后重新监听，监听失败会报错。关闭宿主时释放监听。
- 连接、切换、重命名、回复结束和窗口回到前台也会触发刷新。标题以磁盘为准，缺失的空闲历史不会从旧状态恢复。尚未落盘的纯 Shell 会话只出现在运行会话中。
- 正文变更使对应工作区的搜索失效。摘要不变时不重传列表。手动刷新或无法确定工作区的变更会使所有搜索失效。

## 历史搜索

[客户端](../client.md#列表与输入)按序号发起搜索。每个客户端只保留一个[搜索任务](../../../src/host/search/search-task.ts)，新任务替换旧任务，迟到的请求和取消不会影响新任务。断线或等待下一页超过 60 秒时释放任务。结果只返回给发起方。

1. [`SessionSearch`](../../../src/host/search/scan-sessions.ts) 重新读取当前工作区的索引，先返回标题命中的会话，再按需扫描其余文件的正文。
2. [流式读取器](../../../src/harness/session/history/summary-reader.ts)逐行解析 JSONL，跳过损坏记录和未写完的尾行。只匹配用户和助手的文本块，包括旧分支和压缩前的消息。图片和工具输出不参与匹配。
3. [匹配器](../../../src/protocol/match-search-terms.ts)分段处理长文本，保留 Unicode 码点边界和原文高亮区间，返回首条命中消息的摘要。多个关键词可分散在同一消息的不同文本块，单个关键词不能跨块。

每批最多返回 32 条结果，暂停拉取时不再启动新的文件扫描。各客户端读取摘要和扫描正文共用并发额度，取可用 CPU 并行度的一半向下取整，最少 4、最多 8 个文件。搜索不启动会话，也不缓存正文。

## 聊天记录

[`TranscriptHistory`](../../../src/host/history/projection.ts) 将历史条目转成[协议消息](../../../src/protocol/messages.ts)。`entries` 保存聊天记录，`contextEntryIds` 标记当前上下文的条目。就绪会话和离线历史共用图片、工具结果和子会话读取入口。

[工具结果](../../../src/host/history/tool-output.ts)按展示类型校验，生成 `view` 和摘要。失败时提取错误信息，无法识别的详情保留原始正文。客户端可直接展示 `preview`，大结果另带 `fullId`，展开时从[附件存储](../../../src/host/history/attachment-store.ts)按需读取。原始数据检查器排除展示元数据。

宿主导出 JSONL 时只写当前分支。GUI 额外提供[离线 HTML 导出](../../../src/gui/backend/session/html.ts)，复用历史转换并包含整棵会话树。导入与分享见 [GUI 会话](../gui/sessions.md#分支与历史)。
