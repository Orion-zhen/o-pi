# MCP

opi 会话通过 `pi-mcp` 客户端连接服务，管理工具目录、搜索和分支选择。

## 配置

用户配置为 `~/.pi/agent/mcp.json`，路径跟随 Pi 用户目录。受信任项目可使用 `.pi/mcp.json`，同名服务覆盖全局定义。

GUI“设置 → 服务集成 → MCP 服务”编辑用户配置。修改加入草稿，保存后新建会话或重载资源生效。工具面板中的会话开关不写入配置文件。

[远程工作区](../../remote-worker.md#连接与执行位置)的项目服务必须用 `command` 或 `url` 完整定义。仅设置 `enabled` 或 `exposure` 会报配置错误，不影响全局服务。GUI 对远端项目配置只开放读取，需在远端编辑 `.pi/mcp.json`。

加载时按 `pi-mcp` 的校验结果选择传输方式。显式指定 `type: "stdio"` 时，即使保留了 `url`，也按 `command` 启动程序。省略 `type` 且同时提供 `command` 和字符串 `url` 时，按 HTTP 校验。加载不会改写配置文件。

stdio 服务填写程序、逐项参数、环境变量和工作目录。“粘贴启动命令”按 POSIX 引号与转义拆分参数，不执行 Shell 展开、管道或重定向。

HTTP 服务填写地址、OAuth、Bearer Token、自定义请求头或已登录提供方凭据。OAuth 高级参数和其他字段可通过表单或 JSON 编辑。

`timeout` 以秒为单位，默认 60 秒。工具调用、资源读取和每一页列表请求各自计时。等待工具就绪另有时限。协议协商失败后，如果需要重启 stdio 进程，重试握手的超时取 `timeout` 和 10 秒中的较小值。

协议版本默认自动协商。选择 `2026-07-28` 会直接使用无状态协议，适用于同时支持两种协议的服务。手动编辑配置时，可在顶层添加 `"$schema": "https://pi.dev/schemas/mcp.schema.json"` 获取编辑器提示。

“导入配置”接受完整 `mcpServers` 或单个服务对象，预览后进入草稿。同名与规范化名称冲突需确认或改名。

## 认证

只配置可信服务。全局服务从宿主启动或连接。受信任的 SSH 或 WSL 工作区在远端启动或连接项目服务，详见[远程工作区](../../remote-worker.md)。HTTP 服务会收到配置的认证信息。

凭据可使用 `${ENV_NAME}`，编辑阶段保留引用。`!command` 在运行时取值。表单遮蔽密钥，文件和 JSON 编辑器仍保存明文或引用。

只有全局服务可以用 `auth.provider` 将提供方令牌发送给配置的 MCP 地址。

`/mcp login` 仅适用于宿主直接连接的 HTTP 服务。已配置 `auth.provider` 或 `Authorization` 请求头的服务不使用 OAuth。远端项目服务由 worker 解析配置并发送请求，宿主不提供凭据，也不代为登录。

`oauth.clientRegistration` 默认 `auto`，由 `pi-mcp` 选择 CIMD 或动态客户端注册。显式 `dcr` 强制动态注册，`cimd` 强制使用客户端元数据文档。GUI 省略字段表示 `auto`。

```text
/mcp login
/mcp logout
/mcp reconnect
```

TUI 还可单独输入 `/mcp` 打开当前会话的服务开关。登录、注销和重连命令可以在末尾指定服务名。登录时可通过本机回调完成授权，也可粘贴浏览器跳转后的 URL。取消登录、发起新的管理操作、重载或关闭会话会终止正在等待的授权请求，并释放回调监听。

## 工具暴露

`exposure` 控制服务默认暴露，`toolExposure` 覆盖单工具。精确名称优先于通配规则，通配规则按顺序匹配。

| 方式 | 行为 |
| --- | --- |
| direct | 直接加载 |
| codemode、deferred | 注册延迟工具，按需发现 |
| hidden | 隐藏，无法发现和调用 |

`codemode-deferred` 是上游别名。opi 由 codemode 工具选择决定会话模式，MCP 的 `autoEnableCodemode` 不触发模式切换。

## 会话选择

GUI 工具面板提供服务总开关和单工具开关。关闭服务隐藏其专属工具，包括后续新增工具，保留单工具选择。重新开启后恢复原配置的暴露方式。

选择按会话分支保存，刷新、恢复和重载后保留。共享资源工具 `list_mcp_resources`、`list_mcp_resource_templates`、`read_mcp_resource` 有独立开关，仍可访问已关闭专属工具的服务资源。

普通模式用 `tool_search` 加载可直接声明的延迟工具。参数名不被模型提供方接受的工具只能从脚本调用。GUI 的工具面板不能将它们设为直接工具，恢复会话时也不会向模型声明它们。脚本模式用 `api("服务名")` 查看工具，见 [Codemode](codemode.md)。

配置页的服务启停决定下次装配时是否连接。工具面板的开关仅影响当前分支的可见性和调用。连接管理位于 `src/harness/tools/mcp/client/`，工具声明和选择位于 `src/harness/tools/mcp/catalog/`，GUI 配置页位于 `src/gui/frontend/features/mcp/`。
