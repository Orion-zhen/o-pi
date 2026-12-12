# 消息通知

## Pi SDK 更新检查

Web 和 Desktop 默认在启动时后台检查一次。宿主将构建时实际安装的 `@earendil-works/pi-agent-core` 版本与 npm 的 `latest` 比较。发现更高的稳定版本时，首个前台窗口会用 Toast 显示最新版本号。重连、新建会话和 `/reload` 都不会重复检查。

在“设置 → 消息通知 → 更新提醒”关闭“启动时检查 Pi SDK 更新”，或在 `~/.pi/agent/configs/notices.jsonc` 写入 `"pi_sdk_update": false`，下次启动就不会发起版本查询。设置 `PI_OFFLINE` 也会跳过检查。查询失败时不提示。

## 会话提醒

审批请求和正常任务完成可触发会话提醒。`src/harness/integrations/attention.ts` 将事件转换为会话信息，各前端负责投递。

## 投递条件

GUI 有可见且聚焦的窗口时，不发系统通知。前台窗口正在查看目标会话时不重复提醒，查看其他会话时显示 Toast。点击 Toast 主体打开目标会话，关闭 Toast 不切换会话。完成提醒自动消失，审批提醒保留到关闭或进入目标会话。同一会话只保留最新提醒。Toast 无需浏览器通知权限。

所有 GUI 窗口均不在前台时，沿用系统通知。主动取消和最终助手消息失败时不发送完成提醒。

| 前端 | 投递方式 |
| --- | --- |
| Desktop | Electron 主进程发送原生通知，点击后打开目标会话 |
| Web | 浏览器 API，需要授权和安全上下文 |

Web 同浏览器标签页共享投递标识，每个事件选择一个标签页发送。页面关闭后停止接收通知。Desktop 和不同浏览器分别投递。

## 内容与配置

标题为“OPi 需要审批”或“OPi 任务完成”。正文优先使用会话名，未命名时取首条用户消息开头，合并空白后最多保留 80 个 Unicode 码点。审批通知追加工具名。

通知内容可能显示在锁屏上。完成通知请求静音，审批采用系统声音设置，最终表现由平台决定。

用户可在 `~/.pi/agent/configs/notices.jsonc` 中覆盖[默认偏好](../../../agent/defaults/notices.jsonc)。例如只保留审批提醒，关闭任务完成提醒和 MCP 自动提示。

```jsonc
{
  "completed": { "enabled": false },
  "mcp": false
}
```

`approval` 和 `completed` 各自支持 `enabled` 和 `silent`。关闭提醒不影响审批流程。`resources`、`models`、`mcp`、`telemetry` 控制会话内的自动提示。用户主动执行命令的反馈和运行错误仍会显示。修改后新建会话或执行 `/reload` 生效。

设置 `OPI_NO_NOTIFICATIONS=1` 关闭审批和任务完成提醒。系统权限、勿扰模式和平台应用身份继续生效。

## 用量提示

在 GUI 的“设置 → 消息通知 → 用量提示”中按需开启，展开“提示阈值”调整门槛。也可以编辑 `~/.pi/agent/configs/notices.jsonc`。三项默认关闭，保存后执行 `/reload` 或新建会话生效。正在查看该会话的窗口会收到自动消失的 Toast。用量提示不发系统通知，恢复会话时不重播。

| 开关 | 提示内容 |
| --- | --- |
| `cache_misses` | 重新计费的 token 数和估算的额外费用。切换模型或长时间空闲后会标注相应情况 |
| `cache_warming` | 成功保温的费用。连续的同类保温显示累计费用。保温策略由 `session.jsonc` 的 `cache_warming` 控制 |
| `compaction_costs` | 上下文压缩或分支摘要的计费 token 数和费用。一次压缩涉及多个请求时合并显示 |

未命中估算以最近一次有效的助手请求或缓存保温为基准，取两次提示词 token 数的较小值，减去本次缓存读取量。首次请求、压缩或分支摘要后的首轮，以及从未报告缓存活动的会话均跳过。

以下字段在 `thresholds` 下，默认值见[随包配置](../../../agent/defaults/notices.jsonc)。用户只需填写要覆盖的字段。

| 字段 | 规则 |
| --- | --- |
| `cache_miss_noise_tokens` | 未命中 token 数小于或等于该值时始终忽略 |
| `cache_miss_tokens`、`cache_miss_cost_usd` | 超过噪声门槛后，未命中 token 数或估算的额外美元费用达到任一阈值即提示 |
| `cache_idle_seconds` | 达到该间隔时标注空闲时长。切换模型时优先标注模型变化 |
| `display_cost_usd` | 未命中、压缩和分支摘要的金额低于该值时只显示 token 数。缓存保温始终显示费用 |

## 连接与生命周期

Toast 随 GUI 绘制帧投递。系统通知走独立通道，不等待绘制确认。关注状态绑定连接，断开后清除，重连后重新上报。

通知失败由投递端处理，任务和审批继续运行。
