# 模型、认证与传输

本节上游路径以安装包 `dist/` 为根，`I` 表示 `modes/interactive/interactive-mode.js`。仓库 `M`、`R`、`G` 分别表示 `src/harness/model-services/`、`src/harness/runtime/`、`src/gui/host/`。核对应用对底层协议和凭据的接入，不展开依赖内部实现。

## 当前模型选择

- `R/open-session.ts` 将 `enabledModels` 解析成范围和诊断。`M/selection.ts` 的 `selectSessionModel` 独立选择初始模型，先恢复历史，再使用已配置凭据的默认模型，最后从可用目录回退。默认模型可以处于范围外。这是代码路径判断，未用旧入口的实测结果推断 GUI 请求。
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
|交互启动、按名称选模型、范围选择、登录后刷新并共享并发请求、超时回退。I:942,4594,4785,5391、modes/interactive/model-catalog-refresh.js:2–32|部分|`G/host.ts` 在初始会话启动后异步补刷目录，15 秒后取消。`R/session-services.ts` 首次装配禁止联网。`M/workspace-models.ts` 的登录刷新仅对在线 llama.cpp 主动发现。未核实与上游相同的共享刷新策略。|
|离线开关与本地缓存。core/model-runtime.js:101–114|移植|`G/host.ts` 和 `M/workspace-models.ts` 检查 `PI_OFFLINE`，影响目录联网刷新，不禁止用户主动发起的模型请求。|
|范围的通配符、斜线服务名、字面方括号、模糊匹配、别名优先、思考后缀、去重与歧义诊断。core/model-resolver.js:235–298|移植|`M/scope.ts`、`R/open-session.ts`、`G/session/models.ts`。范围解析与会话初选分开。|
|单模型选择、消歧及未知 ID，core/model-resolver.js:155–228,311–378|替代|GUI 在 `src/gui/frontend/features/models/` 选择具体模型，`G/session/execution.ts` 按标识查找，`R/session/workspace-session.ts` 检查认证。子代理的显式模型需唯一匹配可用目录。|
|enabledModels 控制新会话初选及思考等级。main.js:430–451,734–743|部分|范围可保存并恢复，`M/selection.ts` 初选未使用范围和范围内的思考后缀。|
|分支恢复、保存的默认模型、无认证回退、思考等级裁剪。core/sdk.js:83–144|移植|`M/selection.ts` 从历史恢复模型和等级，缺凭据时对已有消息的会话回退并提示。新会话读取单模型偏好和全局默认值，等级按模型能力夹取。|
|循环切换与当前会话范围，保存默认模型、范围、单模型思考偏好。core/agent-session.js:2160–2269、I:4386,4714,4777|部分|`G/session/models.ts` 的 `persistDefaultModel` 保存默认提供方、模型和全局思考等级。`R/session/workspace-session.ts` 读取 `modelThinkingLevels`，未见对应单项写入动作。分支另有 `src/harness/thinking-level/preferences.ts` 记忆。|
|虚拟模型注册、物理路由、重试、直接请求、状态落盘、按物理模型压缩。core/virtual-models.js、core/model-runtime.js:705 以后|部分|M/virtual-models.ts、M/workspace-models.ts、R/session/workspace-session.ts。生产代码未见 registerVirtualModel 调用，仅 tests/gui/host/host.test.ts 注册。上游插件入口明确删除，当前没有随产品注册的路由模型|
|扩展注册/撤销 provider、OAuth、图片、分类、自定义协议与动态目录钩子。core/provider-composer.js:343–470、core/model-registry.js|明确删除|TASK.md 与 tests/fixtures/pi-migration/README.md。静态 provider 和 models.json 能力独立保留|
|Codemode 访问多类型模型、分类和图片生成。core/model-runtime.js:563–589|移植|src/harness/codemode/models.ts、M/catalog.ts。属于本库适配的调用路径|
|SDK 的延迟响应流、取回与取消。core/model-runtime.js:542–561|未见去向|M/workspace-models.ts 只提供常规流，未见应用调用这三个接口。属 SDK 差异，未证明影响原 opi 用户流程|
|auth.json 凭据读写、进程锁、刷新、取消、结束前等待写入。core/auth-storage.js、core/runtime-credentials.js|移植|M/credentials.ts、M/locked-entries.ts、M/workspace-models.ts。只读与内存 SDK 后端未见对等接口|
|旧 oauth.json、settings.json.apiKeys 自动迁移及提示。migrations.js:17–66、I:981|未见去向|R/initialize.ts、M/credentials.ts 未见转换旧凭据。只影响尚未完成旧格式迁移的目录|
|API key、OAuth、设备 ID、选择/密码/验证码输入、取消和注销。core/model-runtime.js:590、I:5391–5574|部分|`G/session/{login,execution}.ts` 处理选择、密码、验证码、设备 ID、取消和注销。登录后刷新见上文。未见登录后自动设置默认模型的同等流程。|
|Radius 默认目录与自定义 OAuth 网关。core/model-runtime.js:123–137|移植|M/workspace-models.ts、M/schema.ts、M/models.ts|
|Radius 登录后添加或改绑全局 MCP 服务。core/radius-mcp.js:9、cli/auth-login.js:220、I:5593|未见去向|`G/session/login.ts` 未见自动写入全局 MCP。手工配置的 `auth.provider` 在 `src/harness/workspace/mcp/connection.ts` 仍可使用。|
|订阅标识、Anthropic 订阅提示及开关。core/model-runtime.js:367、modes/interactive/components/footer.js:164、I:4624–4641|未见去向|`G/projection/snapshot.ts` 区分 OAuth 能力与认证状态。未见同等订阅判定及 `warnings.anthropicExtraUsage` 提示。|
|按模型分组用量、工具与后台费用、缓存失效估算。core/usage-totals.js:46、core/cache-stats.js:94–109、I:5870–5918|部分|`src/harness/stats/usage.ts`、`R/session/usage-totals.ts`、`src/gui/frontend/features/reports/stats-report.tsx` 提供合计、命中率和保温数据。仍缺按响应模型拆分及缓存失效重计费估算。|
|llama.cpp 服务发现、路由器、上下文、决策与聊天模型、模型分类、加载/卸载、失败恢复、HF 搜索鉴权与下载。extensions/llama/{provider,model-kind,client,huggingface,index,ui}.js|部分|`R/session-services.ts` 注册原生提供方，`M/llama/{provider,model-kind,client}.ts` 接入服务发现、模型分类和请求。`tests/gui/host/session/daily-session.test.ts` 覆盖登录后发现路由器模型和注销。原终端的加载、卸载、HF 搜索和下载界面已随入口移除。|
|流式请求、请求头、用户代理、归属、传输方式、超时、提供方重试。core/sdk.js:192–205,285、core/client-identity.js:17|移植|R/open-session.ts、R/settings.ts、M/stream.ts。只确认普通会话装配|
|全局 httpProxy、环境代理与统一 HTTP 调度器，连接、响应头、正文超时及中断错误处理。main.js:525–526,794–795、core/http-dispatcher.js:38–97|未见去向|`R/environment.ts` 未见读取 `settings.json.httpProxy` 的全局装配。`R/open-session.ts` 传模型超时。Desktop 的 `src/desktop/backend/services/host.ts` 提供系统代理解析，Web 工具有 `src/harness/web-tools/network/dispatcher.ts`，均不能证明此设置生效。|
