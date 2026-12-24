# 配置分层

opi 与 Pi 共用 `models.json`、`mcp.json`、认证和 JSONL 会话。默认用户目录为 `~/.pi/agent/`。`PI_CODING_AGENT_DIR` 可切换目录，Web 和 TUI 的 `--agent-dir <目录>` 参数优先级更高。登录设备 ID 单独保存在 `state/device-id`。opi 不读写 Pi 的用户和项目 `settings.json`，也不会因该文件存在而询问项目信任。

## 模块配置位置

模块 JSONC 按以下顺序合并。默认层内嵌或随包发布，用户和项目文件可以省略，只需填写要覆盖的字段。选择文件和编辑步骤见[配置指南](../../guides/configuration.md)。

```text
安装资源目录/configs/defaults/<name>.jsonc
用户目录/configs/<name>.jsonc
项目/.pi/configs/<name>.jsonc
```

[会话设置](../../../src/harness/session/settings/workspace.ts)在启动和重载时读取以下模块。项目文件只从工作区根目录的 `.pi/configs/` 读取。技能和模板的相对路径仍分别以用户目录和项目的 `.pi/` 为基准。

| 模块及随包默认值 | 项目覆盖 |
| --- | --- |
| [session](../../../configs/defaults/session.jsonc) | 受信任的本地项目，`cache_warming` 除外 |
| [model](../../../configs/defaults/model.jsonc) | 受信任的本地项目。服务与认证另见[模型配置](models/configuration.md) |
| [tools](../../../configs/defaults/tools.jsonc) | 受信任的本地项目可设置 `default_tools`、`extensions` 和 Codemode 参数。受信任的远端项目仅使用 `default_tools`。详见[工具选择](tools/README.md#工具选择) |
| [resources](../../../configs/defaults/resources.jsonc) | 受信任的本地项目，`default_project_trust` 除外 |
| [notices](../../../configs/defaults/notices.jsonc) | 仅用户，见[消息通知](integrations/notifications.md) |

以下三个模块从工作目录向上查找最近的 `.pi` 目录，读取其中的 `configs/<name>.jsonc`。查找不受 Git 边界限制，也不要求项目信任。

| 模块 | 特殊合并规则 |
| --- | --- |
| [file-tools](tools/files/configuration.md) | 项目层只能追加 `blocked_path`、`ignored_path`，可覆盖 `limits` 和 `ignore.builtin_profile` |
| [lsp](workspace/lsp-configuration.md) | 用户 `servers` 整体替换默认集合，项目 `servers` 按 ID 合并，`languages` 按语言 ID 合并 |
| [discord-presence](integrations/discord-configuration.md) | `profiles.<name>.details` 整体替换 |

[审批](tools/approval.md)、[自动标题](session.md#自动标题)、[GUI](../gui/configuration.md)、[Shell](tools/shell.md)、[子代理](tools/subagent.md)和[网页工具](tools/web.md)的模块 JSONC 只接受用户覆盖。

## 项目信任

[`ProjectTrust`](../../../src/harness/workspace/trust/project.ts) 优先复用会话决定，其次查找用户目录 `trust.json` 中适用于当前目录或最近祖先目录的决定。没有决定时：

- 发现[受保护资源](../../../src/harness/workspace/trust/store.ts)时，按用户的 `default_project_trust` 询问、信任或拒绝。例如，项目根目录下的 `.pi/configs/tools.jsonc` 和 `.pi/SYSTEM.md` 都会触发检查。询问选项见 [GUI 会话](../gui/sessions.md#项目信任)。
- 未发现受保护资源时，视为受信任，不缓存这个隐式决定。单独的 `AGENTS.md` 不触发询问。

[远程工作区](../remote-worker.md#配置与项目信任)从宿主读取默认配置和用户配置，从远端读取项目配置。项目路径在工作区一端解析。项目指令、系统提示词、技能、模板和 [MCP 服务](tools/mcp.md)各有独立的加载条件。

## 合并与校验

每层配置的根值必须是对象。普通对象递归合并，数组和标量由后读入的层整体替换，模块特例见上表。默认文件包含 opi 定义的全部固定字段。模型的 `transport`、`thinking_budgets`、`websocket_connect_timeout_seconds`、`retry.max_agent_delay_seconds` 和 `retry.provider` 可按需覆盖，省略时由 SDK 处理。

加载器接受 UTF-8 BOM、注释和尾逗号。非法 JSONC、未知字段、错误类型和语义错误会使加载失败。会话设置先校验所有模块，任一文件出错时保留上次设置。其他模块自行呈现错误，例如文件工具返回 `CONFIG_ERROR`。

本地配置和 GUI 协议使用 `pi-schema` 校验，不启用类型转换。工具参数与模型配置使用 TypeBox 描述。前端预览和宿主保存共用 [GUI 偏好解析](../../../src/protocol/config/parse-preferences.ts)。

[宿主保存模块配置](../../../src/host/config/module-config.ts)时先校验用户覆盖。只有网页工具还需读取默认层，用 [`mergeConfigValues`](../../../src/harness/config/values.ts) 合并后校验。宿主、[模块草稿](../../../src/gui/frontend/features/modules/module-draft.ts)和运行时共用 [`resolveWebToolsConfig`](../../../src/harness/tools/web/config-validation.ts) 检查搜索引擎分组、域名冲突、代理、IP 范围和服务地址。校验通过后，宿主检查原文版本，再以原子操作将用户提交的原文写入文件。生效时机见各模块文档。

## 加载与缓存

异步模块加载器在一次本地加载中只解析一次配置路径。读取前后比较文件指纹，最多读取三次以取得稳定快照。文件工具和网页工具分别缓存本地快照，同一快照的并发调用共用读取，每次返回独立副本。远端项目层不使用本地快照缓存。

[`harness/config`](../../../src/harness/config/) 负责通用配置读写。[加载器](../../../src/harness/config/loader.ts)通过 `CONFIG_DEFINITIONS` 声明各模块的文件名和项目覆盖范围，按校验文件路径和是否要求完整默认字段缓存校验器，使用 `ConfigError` 携带路径和校验详情。

[会话设置](../../../src/harness/session/settings/workspace.ts)根据项目信任决定是否将工作区根目录交给 [`Preferences`](../../../src/harness/config/preferences.ts) 加载项目层。工具和模型分别解释各自的配置字段。[宿主](../../../src/host/config/)处理客户端的配置查询与保存请求。另见[字段约束](../../../configs/schemas/)和[随包默认值](../../../configs/defaults/)。
