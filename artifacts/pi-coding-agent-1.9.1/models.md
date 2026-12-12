# 模型、认证与传输

本节上游路径以安装包 `dist/` 为根，`I` 表示 `modes/interactive/interactive-mode.js`。仓库 `M`、`R`、`G` 分别表示 `src/harness/model-services/`、`src/harness/runtime/`、`src/gui/host/`。核对应用对底层协议和凭据的接入，不展开依赖内部实现。

## 当前模型选择

- `R/open-session.ts` 解析常用模型。`M/selection.ts` 优先使用显式指定、历史、已认证默认模型，再取首个可用常用模型，最后从可用目录回退。
- `G/session/execution.ts` 按 provider 和 ID 切换模型。`G/session/models.ts` 分别保存范围、默认模型及全局思考等级。子代理可通过 `src/harness/subagent/child.ts` 传入初始模型和等级。
- 独立命令行的临时密钥、列模型和凭据输出已移除。当前凭据来自服务配置、环境解析和 `auth.json` 等来源。旧参数组合的对照结果不再作为应用缺陷计数。

## 功能对照

|上游功能及定位|处理情况|仓库证据与差异|
|---|---|---|
|内置服务、默认模型映射、已认证模型列表、按服务与模型查询。core/model-runtime.js:80–137、core/model-resolver.js:9|移植|M/workspace-models.ts、M/selection.ts。沿用内置目录、Google 和 Vertex|
|Google AI Ultra 专属 OAuth 客户端及默认模型。core/client-identity.js:9、core/model-runtime.js:91|明确删除|TASK.md。M/workspace-models.ts 未追加专属客户端，迁移记录 tests/fixtures/pi-migration/README.md|
|自定义服务、同一服务多 API/地址、内置目录增补与覆盖。core/model-config.js:126、core/provider-composer.js:151,350|移植|M/config.ts、M/document.ts、M/schema.ts、M/catalog.ts、M/models.ts。独立校验叠加 opi 自有约束，见 M/validation.ts|
|模型能力、输入限制、上下文、输出上限、成本、提示缓存、思考映射、兼容参数、分档采样。core/provider-composer.js:8–122|移植|M/models.ts、M/pi-ai-schemas.ts、M/schema.ts。另叠加 opi 的请求覆盖和删参逻辑 M/payload.ts|
|字面值、环境变量插值、命令取值、缺项诊断、认证头与模型头。core/resolve-config-value.js:1–250、core/provider-composer.js:329–341,471|移植|M/resolve-value.ts、M/provider-auth.ts、M/stream.ts、M/credentials.ts|
|配置读取失败诊断、会话重载、已删模型回退。core/model-runtime.js:605、I:5624–5684|移植|M/session-config.ts、R/session/workspace-session.ts、R/open-session.ts。相关用例 tests/harness/model-services/native-session.test.ts|
|静态目录与联网目录合并、条件更新、缓存时效、OpenRouter 个性化及旧图片 API 迁移。core/remote-catalog-provider.js:5–171、core/models-store.js|移植|M/remote-catalog.ts、M/workspace-models.ts、M/locked-entries.ts。能否触发刷新见下一项|
|交互启动、按名称选模型、范围选择、登录后刷新并共享并发请求、超时回退。I:942,4594,4785,5391、modes/interactive/model-catalog-refresh.js:2–32|移植|启动先读本地目录，启动后和打开模型管理时共享同一会话的在途刷新。登录后单独刷新该服务。15 秒取消，失败保留缓存。按新目录重算常用模型，保留临时选择。见 `G/host.ts`、`G/session/execution.ts`、`M/remote-catalog.ts`。|
|离线开关与本地缓存。core/model-runtime.js:101–114|移植|`G/session/execution.ts` 和 `M/workspace-models.ts` 检查 `PI_OFFLINE`，影响目录联网刷新，不禁止用户主动发起的模型请求。|
|范围的通配符、斜线服务名、字面方括号、模糊匹配、别名优先、思考后缀、去重与歧义诊断。core/model-resolver.js:235–298|替代|`M/scope.ts` 仅解析模型。等级后缀只用于子代理显式指定模型，见 `M/selection.ts`。|
|单模型选择、消歧及未知 ID，core/model-resolver.js:155–228,311–378|替代|GUI 在 `src/gui/frontend/features/models/` 选择具体模型，`G/session/execution.ts` 按标识查找，`R/session/workspace-session.ts` 检查认证。子代理的显式模型需唯一匹配可用目录。|
|enabledModels 控制新会话初选及思考等级。main.js:430–451,734–743|替代|常用列表决定快捷切换的顺序。默认模型可在列表外，不可用时优先回退到首个可用常用模型。|
|分支恢复、保存的默认模型、无认证回退、思考等级裁剪。core/sdk.js:83–144|移植|`M/selection.ts` 恢复历史，缺凭据时对已有消息的会话回退并提示。初选和切换读取模型配置及全局默认值，等级按能力裁剪。|
|循环切换与当前会话范围，保存默认模型、范围、单模型思考偏好。core/agent-session.js:2160–2269、I:4386,4714,4777|替代|GUI 用常用菜单快速切换，显式保存列表或默认模型与全局等级。单模型默认值由模型服务编辑器写入 `models.json`。分支记忆见 `src/harness/thinking-level/preferences.ts`。|
|虚拟模型注册、物理路由、重试、直接请求、状态落盘、按物理模型压缩。core/virtual-models.js、core/model-runtime.js:705 以后|明确删除|移除注册、路由、状态、压缩分支和专属展示。服务端返回的 `responseModel` 仍用于统计。|
|扩展注册/撤销 provider、OAuth、图片、分类、自定义协议与动态目录钩子。core/provider-composer.js:343–470、core/model-registry.js|明确删除|TASK.md 与 tests/fixtures/pi-migration/README.md。静态 provider 和 models.json 能力独立保留|
|Codemode 访问多类型模型、分类和图片生成。core/model-runtime.js:563–589|移植|src/harness/codemode/models.ts、M/catalog.ts。属于本库适配的调用路径|
|SDK 的延迟响应流、取回与取消。core/model-runtime.js:542–561|明确删除|不提供 `streamDeferred`、`fetchDeferred`、`cancelDeferred`。迁移前后的 GUI 均无调用方。普通流式响应和停止生成保留。|
|auth.json 凭据读写、进程锁、刷新、取消、结束前等待写入。core/auth-storage.js、core/runtime-credentials.js|移植|M/credentials.ts、M/locked-entries.ts、M/workspace-models.ts。只读与内存 SDK 后端未见对等接口|
|旧 oauth.json、settings.json.apiKeys 自动迁移及提示。migrations.js:17–66、I:981|明确删除|登录凭据使用 `auth.json`。启动时不导入、改名或清理旧凭据，服务配置和环境变量仍可使用。|
|API key、OAuth、设备 ID、选择/密码/验证码输入、取消和注销。core/model-runtime.js:590、I:5391–5574|替代|`G/session/{login,execution}.ts` 处理认证、取消和注销。登录时当前未选模型才自动选择该服务的可用模型，没有聊天模型则提示。全局默认仅显式保存。|
|Radius 默认目录与自定义 OAuth 网关。core/model-runtime.js:123–137|移植|M/workspace-models.ts、M/schema.ts、M/models.ts|
|Radius 登录后添加或改绑全局 MCP 服务。core/radius-mcp.js:9、cli/auth-login.js:220、I:5593|替代|上游在登录后询问是否写入全局 `mcp.json`。opi 通过 [MCP 认证表单](../../src/gui/frontend/features/mcp/mcp-auth-fields.tsx)显式设置 `auth.provider`，由 `src/harness/workspace/mcp/connection.ts` 读取。登录不改变 MCP 配置。|
|订阅标识、Anthropic 订阅提示及开关。core/model-runtime.js:367、modes/interactive/components/footer.js:164、I:4624–4641|明确删除|删除无 GUI 消费方的统计字段 `usingSubscription`，不从 OAuth 推断订阅。取消 Anthropic 专属警告和开关。`src/harness/usage/providers/anthropic.ts` 仍在 `/usage` 展示服务返回的额外用量。|
|按模型分组用量、工具与后台费用。core/usage-totals.js:46、I:5870–5918|移植|`src/harness/stats/usage.ts` 按提供方与 `responseModel ?? model` 汇总对话和后台请求。工具和摘要单列。保温已计入总量。`src/gui/frontend/features/reports/stats-report.tsx` 展示明细。|
|缓存失效及重复计费估算。core/cache-stats.js:94–109|明确删除|保留缓存读写、命中率和保温费用，不推测失效原因和额外费用。|
|llama.cpp 服务发现、路由器、上下文、决策与聊天模型、模型分类、加载/卸载、失败恢复、HF 搜索鉴权与下载。extensions/llama/{provider,model-kind,client,huggingface,index,ui}.js|明确删除|删除内置提供方、登录、发现、分类、分词探测和专属管理能力。通过普通自定义服务使用兼容接口，见[配置示例](../../docs/reference/models/examples.md)。|
|流式请求、请求头、用户代理、归属、传输方式、超时、提供方重试。core/sdk.js:192–205,285、core/client-identity.js:17|移植|R/open-session.ts、R/settings.ts、M/stream.ts。只确认普通会话装配|
|全局 httpProxy、环境代理与统一 HTTP 调度器，连接、响应头、正文超时及中断错误处理。main.js:525–526,794–795、core/http-dispatcher.js:38–97|替代|删除 `settings.json.httpProxy` 和跨宿主统一调度。Web 使用环境代理，Desktop 使用 Electron 网络栈，网页工具独立配置。见[宿主网络](#宿主网络)。|

[日常会话测试](../../tests/gui/host/session/daily-session.test.ts)覆盖常用模型回退、思考等级、首次登录、目录失败、并发刷新和自定义服务请求。[统计测试](../../tests/harness/stats/collector.test.ts)核对实际响应归因、后台请求、工具和摘要费用。

## 宿主网络

- Web 的 `R/initialize.ts` 仅在 Node 配置了 HTTP 或 HTTPS 代理时启用 Undici 的 `EnvHttpProxyAgent`。Bun 直接使用内置代理支持。两者都支持 `NO_PROXY`。
- Desktop 在 `src/desktop/backend/services/runtime.ts` 注入 Electron 的 `net.fetch`。网页工具单独选择[网络策略](../../docs/reference/web-tools/network.md)，保留显式代理和 Desktop 系统代理解析。
- `R/open-session.ts` 以 `httpIdleTimeoutMs` 作为模型请求超时的后备值，不统一修改所有 HTTP 连接的响应头和正文空闲超时。
- [Web 模型请求测试](../../tests/web/proxy.test.ts)使用本地 HTTP 代理和模型服务，核对 HTTP 转发、HTTPS 隧道请求、响应头超时、流式断线、主动取消和后续直连。HTTPS 仅核对 CONNECT 目标，未连接外部提供方。
