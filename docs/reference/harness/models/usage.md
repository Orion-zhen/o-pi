# 用量与余额

GUI 点击侧栏的“用量情况”，TUI 使用以下命令：

```text
/usage
/usage refresh
```

GUI 和 TUI 的用量面板按服务商展示套餐剩余额度、重置时间、重置卡明细和 API 余额。TUI 会随终端宽度调整布局，可用方向键滚动或用 PgUp / PgDn 翻页，退出面板后输入 `/usage refresh` 刷新。

## 提供方

| 提供方 | 凭据与内容 |
| --- | --- |
| Claude `anthropic` | OAuth 套餐窗口 |
| Codex `openai-codex` | OAuth 套餐窗口与累积重置额度 |
| Kimi Code `kimi-coding` | OAuth 套餐窗口 |
| Grok `xai` | OAuth 套餐窗口 |
| MiniMax `minimax`（国际站）、`minimax-cn`（国内站） | M Plan 订阅 Key 对应的周额度和适用的 5 小时额度 |
| OpenCode Go `opencode-go` | Go 订阅覆盖的 API Key 对应的 5 小时、周和月额度 |
| DeepSeek `deepseek` | API key 对应的官方余额 |

凭据通过会话的 `modelRuntime.getAuth()` 获取，未配置项隐藏。DeepSeek 可使用 `DEEPSEEK_API_KEY`，金额保留原币种与精度。

MiniMax [国际站](https://platform.minimax.io/docs/m-plan/faq)使用 `MINIMAX_API_KEY`，[国内站](https://platform.minimax.cn/docs/m-plan/faq)使用 `MINIMAX_CN_API_KEY`。请配置对应站点的订阅 Key，不能使用按量付费 Key。Scale 不设 5 小时限额，只展示周额度。

[OpenCode Go](https://opencode.ai/docs/console/go/#usage) 可使用 `OPENCODE_API_KEY`。套餐进度条统一显示剩余百分比：MiniMax 直接使用接口返回的剩余比例，OpenCode Go 用 100% 减去接口返回的已用比例。若返回 HTTP 403，请检查该 Key 所属的工作区和成员是否有 Go 订阅权益。

Codex 直接使用 Pi OAuth 请求。重置卡详情查询失败时仍展示额度窗口和主接口提供的可用数量。到期时间缺失或为 `null` 表示未设到期时间。到期时间无效的卡片不展示，也不影响服务商报告的可用数量。

## 查询

各提供方并发查询，单家失败在对应区域显示脱敏错误。结果缓存 60 秒，refresh 绕过已完成缓存，并发调用共享在途请求。

GUI 刷新时保留当前内容，结束后替换快照。凭据和响应正文不写入会话历史或模型上下文。

套餐接口按当前第一方字段解析，接口变化时对应区域报告失败。DeepSeek 使用[公开余额接口](https://api-docs.deepseek.com/zh-cn/api/get-user-balance/)。

`UsageService.load()` 返回可序列化的快照。每家服务商的 `kind` 为 `plan`、`balance` 或 `error`。时间使用 ISO 8601 字符串。

## Codex 重置卡

GUI 中每张可用卡右侧提供「使用」按钮。第一次点击切换为「确定」，再次点击才消耗该卡。点击其他位置或按 Esc 取消确认。各行共享列宽，窄容器自动换行，按钮保持右对齐。

执行期间禁用兑换和刷新，收到服务商结果后自动刷新用量与卡片列表。兑换结果与刷新结果分开处理。兑换已确认但刷新未完成时，保留原内容并提示刷新失败，不将兑换标记为结果不明。

结果不明时不会自动重试。在当前面板重试同一张卡会复用请求 ID，查询失败或取消不会清除该 ID。收到明确兑换结果后才更换请求 ID。关闭面板不会撤销已发送的请求，请重新查询用量确认结果。

兑换沿用 Codex OAuth，通过第一方内部接口提交卡片 ID 和幂等请求 ID。该接口可能随服务商更新而变化。
