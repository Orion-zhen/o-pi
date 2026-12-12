# 参考文档

[命令索引](runtime/commands.md) · [配置分层](workspace/configuration.md) · [工具选择](tools/README.md#工具选择) · [用户使用指南](../README.md#用户使用指南)

## 运行时与会话

| 主题 | 查阅内容 | 源码 |
| --- | --- | --- |
| [运行时](runtime/README.md) | 启动、交互入口、本地与远程执行端、子进程 | [runtime](../../src/harness/runtime/) |
| [会话](session/README.md) | 消息队列、请求、历史回放、压缩与重试、[自动标题](session/auto-title.md) | [session](../../src/harness/session/) |
| 上下文 | [系统提示词](context/system-prompt.md)、[技能](context/skills.md)、[模板](context/templates.md)、[词元估算](context/token-counter.md)、[裁剪](context/prune.md) | [context](../../src/harness/context/) |
| [模型](models/README.md) | [配置与认证](models/configuration.md)、[思考等级](models/thinking.md)、[请求体](models/payload.md)、[套餐用量与余额](models/usage.md) | [models](../../src/harness/models/) |
| 统计与遥测 | [会话用量与缓存保温](observability/stats.md)、[工具调用与报告](observability/telemetry.md) | [observability](../../src/harness/observability/) |
| 集成 | [消息通知](integrations/notifications.md)、[Discord Presence](integrations/discord-presence/README.md)、[o-pet](integrations/o-pet.md) | [integrations](../../src/harness/integrations/) |

## 工具与工作区

| 主题 | 查阅内容 | 源码 |
| --- | --- | --- |
| [工具](tools/README.md) | [文件](tools/files/README.md)、[Bash 与 PowerShell](tools/shell.md)、[网页](tools/web/README.md)、[子代理](tools/subagent/README.md) | [tools](../../src/harness/tools/) |
| 调用与审批 | [Codemode](tools/codemode/README.md)、[脚本接口](tools/codemode/scripts.md)、[MCP](tools/mcp.md)、[审批](tools/approval/README.md)、[参数修复](tools/repair.md) | [工具装配](../../src/harness/session/tools/) |
| 工作区 | [配置分层与项目信任](workspace/configuration.md)、[SSH 与 WSL](workspace/remote.md)、[路径与访问](workspace/paths.md)、[忽略规则](workspace/ignore.md)、[LSP](workspace/lsp/README.md) | [workspace](../../src/harness/workspace/) |
| 平台 | [HEIC 解码](platform/heic.md) | [platform](../../src/harness/platform/) |

## 界面与开发

- [GUI](gui/README.md)：[会话](gui/sessions.md)、[工作区与文件](gui/workspace.md)、[设置](gui/configuration.md)、[存储](gui/storage.md)、[架构](gui/architecture.md)、[设计规范](gui/design.md)、[诊断](gui/diagnostics.md)。
- [构建与资源](development/build.md) · [测试](development/testing.md) · [性能基准](development/benchmark.md)
- [Pi 上游跟进与 JSONL 会话兼容](upstream.md)
