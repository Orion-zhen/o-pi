# 模型配置与认证

GUI 和会话共用 `models.json`。文件支持 UTF-8 BOM、`//` 行注释和尾逗号，不支持 `/* ... */` 块注释。GUI 保存后点击“重载资源”，应用到当前会话。

## 原生字段

服务通过 `baseUrl`、`api`、`apiKey`、`headers` 和 `compat` 配置连接。`models` 是模型定义数组。同一服务按 `type` 和 `id` 区分模型。同一类型的 ID 不能重复，不同类型可以同名。

| `type` | 覆盖字段 | 定义要求 |
| --- | --- | --- |
| `chat`（默认） | `modelOverrides` | 使用聊天协议，可继承服务的 `api` |
| `image` | `imageModelOverrides` | `output` 默认为 `["image"]`，显式填写时必须包含 `image` |
| `classifier` | `classifierModelOverrides` | 必须填写正数 `contextWindow` |

模型可单独设置 `api` 和 `baseUrl`。省略时先使用服务配置，再从 SDK 目录继承，不从 `models` 中的其他定义继承。图片和分类模型不使用服务的聊天协议，只能从同类型、同 ID 的 SDK 模型继承协议。保存和重载时，opi 会先从本地缓存恢复需要继承的 SDK 目录，再检查模型协议和地址。检查不会联网，调整模型顺序不会改变继承结果。

服务可以暂不添加模型，但不能只填 `name` 或 `api`。可以先填 `baseUrl` 或 `apiKey`。模型协议必须由对应服务或 SDK 的同类型协议注册表支持。只有聊天模型参与会话选择，图片和分类模型供 [Codemode](../tools/codemode-scripts.md#models) 调用。

使用 `"oauth": "radius"` 时必须在服务上填写 `baseUrl`。保存配置和预览连接时都会检查。保存时如果无法读取需要继承的目录，opi 会报告错误，不写入配置。

打开会话、重载资源或刷新目录时，如果某个服务的配置无效，opi 会报告错误并跳过该服务的全部覆盖，包括请求参数。内置服务继续使用 SDK 目录，其他有效服务不受影响。下一次聊天请求使用最新目录中的模型定义，旧定义对应的保温任务停止。修正配置后重载资源即可重新应用。

聊天模型常用字段：

| 字段 | 含义 |
| --- | --- |
| `id`、`name` | 模型标识与展示名称 |
| `reasoning` | 是否支持思考 |
| `thinkingLevelMap` | 等级可用性和提供方值 |
| `input`、`inputLimits` | 输入类型和图片、请求大小限制 |
| `contextWindow` | 上下文容量，默认 128000 |
| `maxTokens` | 请求输出上限，须大于 0 |
| `cost`、`promptCache` | 费用和缓存信息 |
| `samplingParams` | 采样参数 |
| `samplingParamsByThinkingLevel` | 按思考等级覆盖采样参数 |
| `headers`、`compat` | 请求头与兼容选项 |

`models` 添加或替换目录中的定义，随后按类型应用对应的覆盖项。覆盖项不能更改 `api` 或 `baseUrl`。请求头名称不区分大小写，模型覆盖项优先于模型定义，模型定义优先于服务配置。会话先确定有效思考等级，再合并模型、等级和单次请求的采样参数。

对于配置文件中的服务，Chat Completions 和 Responses 普通聊天仅在模型定义或覆盖显式设置 `maxTokens` 时发送输出上限。未设置时由服务端决定。GUI 和原生会话的缓存保温使用 `pi-ai` 适配器为保温请求生成的最小输出上限，不沿用普通聊天预算。如果 `dropParams` 明确删除适配器使用的上限字段，则不发送保温请求。独立标题和压缩请求继续使用各自预算。

会话按 `inputLimits.images` 处理新附件和工具返回的图片。图片无法转换，或开启自动缩放后仍超过限制时，会话用文字提示代替原图。切换模型保留已有历史。

## 扩展字段

字段与原生字段平铺：

| 字段 | 位置 | 含义 |
| --- | --- | --- |
| `extraBody` | provider | 请求体附加字段 |
| `dropParams` | provider、model、modelOverrides | 删除请求字段 |
| `defaultThinkingLevel` | model、modelOverrides | 选择模型时采用的等级 |

provider 的 `dropParams` 与有效模型的 `dropParams` 依次应用，模型覆盖优先于模型定义。会话通过 `applyRequestOptions` 改写请求体，不限制 API，也不额外要求声明 `baseUrl` 或 `api`。具体字段遵循对应适配器的 payload 格式。

如果内置服务只配置了 `extraBody` 或 `dropParams`，Pi 会报错。添加 `"headers": {}` 即可保留原生连接配置。opi 仍能加载这类旧配置，但在 GUI 保存前需要补充 Pi 原生字段。

`timeoutMs`、`maxRetries` 扩展已移除。请从旧配置中删除这两个字段，加载与保存会提示错误，不会静默忽略。请求超时与重试使用会话设置。

新会话初选和切换模型时读取 `defaultThinkingLevel`，已有分支偏好优先。推理能力需显式声明 `reasoning: true`。

## 代理和超时

Web 和 TUI 在宿主机上读取 `HTTP_PROXY`、`HTTPS_PROXY` 和 `NO_PROXY`。使用本地模型时，可将 `localhost,127.0.0.1` 加入 `NO_PROXY`。Desktop 的模型 HTTP 请求使用 Electron 系统代理。[网页工具](../tools/web.md#网络配置)单独配置代理。

会话模型请求优先使用单次请求的超时设置，其次使用 `configs/model.jsonc` 的 `retry.provider.timeout_seconds`，最后使用 `http_idle_timeout_seconds`（默认 300 秒）。WebSocket 连接超时由 `websocket_connect_timeout_seconds` 控制。

重试的初始延迟、会话重试延迟上限和服务商重试延迟上限分别使用 `retry.base_delay_seconds`、`retry.max_agent_delay_seconds` 和 `retry.provider.max_retry_delay_seconds`，都以秒为单位。具体超时行为由模型协议实现决定，流式回复可手动停止。

## 认证

运行时密钥优先于存储凭据，存储凭据优先于配置密钥。opi 统一处理 `models.json`、`auth.json` 和登录状态。

| 值 | 解释 |
| --- | --- |
| `"sk-..."` | 明文 |
| `"$NAME"`、`"${NAME}"` | 环境变量 |
| `"!command"` | 请求时执行命令取值 |
| `"$$"`、`"$!"` | 字面量 `$`、`!` |

自定义服务的环境变量需显式引用。无认证服务可使用服务允许的占位密钥，如 local。`EMPTY` 也是普通密钥字符串。

认证请求头遵循各 API 协议。自定义 Authorization 可覆盖对应默认值。只使用自定义请求头的服务仍需提供原生可用凭据或占位密钥。调用方可用 null 请求头移除对应字段。

配置可能含密钥，Unix 下可限制权限：

```bash
chmod 600 ~/.pi/agent/models.json
```

## 兼容选项

`compat` 使用 `pi-ai` 原生字段，未配置项采用 `pi-ai` 默认行为。`chatTemplateKwargs`、`chatTemplateArgs` 和提供方路由对象按原生规则合并。

```json
{
  "compat": {
    "thinkingFormat": "chat-template",
    "supportsReasoningEffort": false,
    "chatTemplateKwargs": { "enable_thinking": { "$var": "thinking.enabled" } }
  }
}
```

Chat Completions 的标准格式直接设置 `compat.thinkingFormat`，未配置时继承或使用 `pi-ai` 检测结果。Responses 使用 `pi-ai` 原生 reasoning。思考配置见[思考传递](thinking.md)，改写顺序见[请求体](payload.md)。

## GUI 模型服务

加载配置或从 JSON 切换到表单前，必须通过语法和 schema 校验。无效配置留在源码编辑器中修正。表单编辑中的无效输入会禁止保存，不自动切换到源码。模型缺少必填项时，收起模型或服务仍能看到错误摘要。

模型列表只显示和编辑 `models` 中的定义。存在同类型、同 ID 的覆盖项时，表单会提示对应的 JSON 字段。运行时优先使用覆盖项，因此选择“免费”不会清除覆盖项中的单价。如需调整覆盖项，请编辑 JSON。

展开模型的“计费”，选择“手动填写”后，按 `$ / 1M Token` 设置输入、输出、缓存读取和缓存写入单价。首次填写时，其他单价默认为 0。选择“免费”将 `cost` 替换为四项零单价，选择“未配置”删除 `cost`。要单独调整 `cost.tiers` 或 `cost.imageOutput`，请编辑 JSON。

表单按模型类型列出已注册的协议。未指定协议时，表单根据会话的 SDK 目录显示继承值。修改认证设置或重新检测连接不会改变继承的协议。没有会话或仅浏览离线历史时使用内置目录。切换会话或读取协议期间暂停表单编辑，保留草稿。读取失败后可重试，也可切换到 JSON 源码编辑和保存。

输入模型 ID 可筛选候选，也可手动添加。聊天模型的 API 协议在“协议兼容”中设置，图片和分类模型的 API 协议直接显示在“模型类型”下方。所有模型的 API 地址都在“协议兼容”中设置。Gemini 聊天协议可配置 `thinkingConfig` 和 `requiresToolCallId`。表单保留注释、未修改字段和其他服务配置。

保存服务后，设置页会自动检测已保存的连接，无需先重载会话。保存前可点击“获取模型”或连接状态标记检测草稿。输入时不会自动发送草稿。检测不会保存配置或替换会话中的服务。

检测地址与当前会话中的服务地址不同时，检测只使用配置中明确填写的 `apiKey` 和请求头，不会自动使用旧服务的登录凭据或环境密钥。可在 `apiKey` 中显式引用环境变量。重载后的会话仍按正常认证顺序选择凭据。

服务已指定 `api` 和 `baseUrl` 时，调整模型顺序或修改模型地址不会中断候选查询。不支持远端查询的协议只读取本地模型目录。已保存配置与会话不一致时，表单显示“待重载”，连接状态仍反映实际检测结果。添加并保存模型后，手动重载一次即可在会话中选择模型。
