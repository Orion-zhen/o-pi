# TUI

[`opi`](../../src/tui/main.ts) 要求标准输入和输出都连接到交互式终端。它用 pi-tui 建立全屏界面，在进程内创建[交互宿主](host/README.md)。启动方式和快捷键见 [TUI 使用指南](../guides/getting-started.md#tui)。

## 会话与输入

[`Workbench`](../../src/tui/workbench/workbench.ts) 直接通过 [`HostConnection`](protocol.md) 接收会话快照、流式消息和只读历史。它复用[客户端逻辑](client.md)组织回复、搜索会话和编辑草稿。首次打开会话保留加载期间的输入。切换会话时按会话 ID 保存草稿，重建输入框以隔离补全、撤销记录和粘贴缓冲区。

输入框先匹配[终端命令](../../src/tui/commands/catalog.ts)，在本地打开界面或向宿主提交结构化操作。普通消息和[通用命令](host/commands.md)按原文提交。`/panel` 开关[侧栏](../../src/tui/sidebar/)，可查看会话、分支、文件和统计。模型选择、登录和审批由[弹窗](../../src/tui/overlays/)处理。

侧栏在 100 列及以上停靠，窄屏打开时浮动。切换布局时保留搜索输入和焦点。用户打开的菜单可立即接收同一批按键，宿主发起的审批和输入请求要等弹窗显示后才能确认。

## 终端命令

- `/thinking` 不带参数时直接打开思考等级选择器。`/scoped-models` 中按 Ctrl+S 保存常用模型及顺序。
- `/copy` 通过 OSC 52 请求终端复制最后一条助手回复，需终端允许访问剪贴板。输入框中按 Ctrl+X 优先复制选区，无选区时执行 `/copy`。
- 导出仅支持 `/export jsonl`。宿主导出当前分支，终端将文件写入启动 `opi` 的目录，不覆盖同名文件。
