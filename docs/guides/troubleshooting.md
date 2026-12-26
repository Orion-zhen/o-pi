# 故障排查

## 配置加载失败

按错误中的实际文件路径检查 JSONC、字段名和类型。用户配置只保留需要覆盖的字段，默认值与 schema 位于仓库的 `configs/defaults/` 和 `configs/schemas/`。

配置层级、环境变量和合并规则见[配置分层](../reference/harness/configuration.md)。GUI 的 JSON 编辑入口可以修复损坏配置。保存冲突时先复制草稿，再重新读取文件。

## 模型不可用或请求失败

1. 检查认证和服务地址。
2. 确认 `models.json` 中的模型 ID 和 API 类型。
3. 保存后重载当前会话。
4. 检查服务返回的错误，以及思考、采样和输出上限配置。

GUI 的候选列表需要服务支持 `GET <baseUrl>/models`。列表获取失败时可以手动填写模型 ID。详细检查见[模型排障](../reference/harness/models/troubleshooting.md)。

## 文件工具拒绝访问或编辑

- `READ_REQUIRED`：先读取目标文件。
- `STALE_READ`：文件已有外部变更，重新读取后编辑。
- `PROTECTED_PATH`：检查 `file-tools.jsonc` 中的受阻路径。
- `OLD_TEXT_NOT_UNIQUE`：使用错误返回的唯一上下文，或补充匹配文本。
- `OLD_TEXT_NOT_FOUND`：检查原文和替换之间的依赖，按提示重试。

输出截断时按结果中的续读范围或缩小搜索范围。完整行为见[文件工具](../reference/harness/tools/files/README.md)。

## LSP 没有结果

运行 `/lsp status`，查看配置路径、状态和 `last_error`。确认语言服务器位于工作区所在机器的 `PATH` 中，命令参数和[语言选择器](../reference/harness/workspace/lsp-configuration.md#语言与选择器)正确。

GUI“设置 → 文件处理 → LSP 服务器”可检查可执行文件位置。修复后运行 `/lsp reload`，下次文件工具调用会重新连接。

## 网页请求失败

检查搜索引擎凭据、[网络代理](../reference/harness/tools/web.md#网络配置)和域名过滤。除直连本机回环外，私网网页默认需要审批。需要登录态时，检查 [Cookie 文件、域名黑名单和过期时间](../reference/harness/tools/web.md#cookie)。

`webfetch` 读取 HTML 时会[执行页面脚本](../reference/harness/tools/webfetch.md#网页脚本)。如需查看原始响应，使用 `source` 模式。跨源资源、登录验证或交互后加载的内容仍可能缺失。`partial` 表示检测到内容遗漏，`next` 表示可以继续读取的文本位置。

## GUI 异常或卡顿

展开页面中的“错误详情”，复制诊断信息。Desktop 默认仅在界面加载失败、整页渲染失败或渲染进程退出时保存日志。

排查卡顿或其他异常时，退出 Desktop，设置环境变量 `OPI_GUI_DEBUG=1` 后重新启动，即可记录全部页面异常和操作时间线。在仓库中可运行 `OPI_GUI_DEBUG=1 bun run dev:desktop`。排查完成后退出应用，移除该变量再启动。

诊断日志位于：

| 平台 | 默认路径 |
| --- | --- |
| Windows | `%APPDATA%\opi-desktop\logs\gui-timing.jsonl` |
| macOS | `~/Library/Logs/opi-desktop/gui-timing.jsonl` |
| Linux | `~/.config/opi-desktop/logs/gui-timing.jsonl` |

Linux 设置 `XDG_CONFIG_HOME` 时使用该目录。日志轮转文件为 `gui-timing.jsonl.1`。保留两份日志和问题发生时间，字段含义见 [GUI 诊断](../reference/gui/diagnostics.md)。

界面报错后后台任务可能仍在运行，先检查任务状态，再决定是否重发。分享诊断信息前检查路径和异常文本中的敏感内容。Web 页面诊断需要手动复制保存。
