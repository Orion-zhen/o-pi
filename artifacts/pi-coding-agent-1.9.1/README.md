# pi-coding-agent 1.9.1 功能去向审计

**当前只验收 WebUI 和 Desktop。** 两端共用会话、模型、工具和工作区运行时。独立 CLI、TUI 及其专用代码已移除。上游终端的参数、管理子命令、交互动作与快捷键不再计作迁移缺口。宿主启动参数、远程 worker 和子代理仍在使用。

**阶段 9 已移除原包依赖。** 见[干净安装、构建与运行记录](../../tests/fixtures/pi-migration/README.md#阶段-9断开安装与打包依赖)。诊断、分享、版本提示、模型清单及运行时原有的 5 项部分覆盖能力已按当前实现更新，其余条目保留阶段 9 前的审计快照。

**诊断仅限本地。** 保留[异常查看、复制和桌面日志](gui.md#本地诊断)。明确删除故障上报和在线会话分享，保留本地导出。

复核日期为 2026-12-12。上游为本机安装的 `node_modules/@earendil-works/pi-coding-agent` 1.9.1。仓库按 `3c31d684` 上的当前工作树核对，含尚未提交的入口清理。迁移前基准为 `874395b7`。`TASK.md` 仅作为原迁移背景，涉及终端的旧验收项以当前产品范围为准。

## 分项清单

|清单|核对结果|
|---|---|
|[GUI 入口和工作区](gui.md)|两端启动、远程连接、会话操作、登录、审批、配置与旧数据迁移。|
|[模型、凭据和传输](models.md)|29 项中，14 项移植、7 项替代、8 项明确删除。用量明细与缓存失效估算分列。|
|[会话、上下文、恢复和统计](runtime.md)|46 项中，30 项移植、12 项替代、4 项明确删除。|
|[资源、工具、Codemode 和 MCP](tools.md)|资源来源、冲突提示和技能命令开关已接入 GUI。8 个上游工具均有替代路径。4 个上游内置模块中，llama.cpp 已明确删除。|
|[settings.json 逐字段核对](settings.md)|62 个顶层键展开为 88 项。其中 26 项终端专用设置在范围外，36 项有对应路径，5 项部分支持，6 项未见消费。其余 15 项为元数据、明确删除、原有排除或已有取舍。|
|[上游包覆盖索引](index.md)|271 个非 bundle JS 文件、158 个运行时导出、314 个仅类型导出、41 个具名扩展事件、33 个 RPC 命令和 5 份 schema。索引保留上游原名，便于追溯。|

“移植”表示已找到执行路径，“替代”表示由 opi 的实现承接，“部分”表示仍有行为差异。“未见”表示未找到相应路径。同一行为可能同时出现在多个清单中，不能将各表的差异数相加。

## 旧反例如何处理

此前 8 组反例均以已移除的入口触发。当前按仍可到达的业务重新核对。

|原检查项|当前结论与证据|
|---|---|
|临时密钥、子命令误投、截断文本输出|参数解析、临时密钥覆盖、独立管理命令和文本输出模式均已移除。GUI 的提供方登录、认证取消和模型选择见[模型清单](models.md)。|
|工具过滤|旧参数过滤场景已退出范围。GUI 通过配置、服务及工具开关和分支历史选择工具。[MCP 发现测试](../../tests/gui/host/session/mcp-discovery.test.ts)覆盖迟到、重载、撤回和脚本调用。|
|分支导出、分叉|[日常会话测试](../../tests/gui/host/session/daily-session.test.ts)区分 JSONL 当前分支与 HTML 整树。[多会话测试](../../tests/gui/host/session/multi-session-cases.ts)覆盖用户消息前分叉和保留指定节点。|
|只读操作、存储和恢复|独立查询与会话 ID 前缀选项已移除。[迁移基线](../../tests/gui/host/projection/migration-baseline.test.ts)核对历史读取和旧格式，[分支恢复](../../tests/gui/host/session/branch-resume.test.ts)核对重开续聊。自定义 `sessionDir` 设置另列为未见消费。|

## 模型功能取舍

常用模型用于快速切换和默认模型失效时的回退。单模型思考默认值在模型服务中设置。用量按实际响应模型拆分。明确删除虚拟模型、llama.cpp 专属接入、缓存失效费用估算、SDK 延迟响应接口、旧凭据自动迁移、订阅标识和 Anthropic 专属警告。Radius 使用通用 MCP 认证表单。Web 与 Desktop 分别处理代理，删除 `settings.json.httpProxy`。详见[模型清单和网络验证](models.md)。

## 仍需核对的差异

- **配置和数据**　未见对散落的 JSONL 及旧模板目录的完整自动迁移。
- **单独记录的上游能力**　实验性分析未见同等入口，未将其计为已验证的 GUI 故障。外部插件、通用扩展 UI、第三方动态注册、Pi 包管理、对外 RPC 和 JSON 事件流等沿用原迁移排除项。

## 阶段 9 前的剩余依赖

|位置|现状|
|---|---|
|`package.json`|仍直接依赖 `@earendil-works/pi-coding-agent@1.9.1`。|
|`src/gui/host/{host,changelog}.ts`|动态加载上游版本检查及更新日志解析。|
|`scripts/build/{assets,app,bun}.mjs`|资源收集解析上游安装位置，非 worker 包复制清单、说明、变更日志、文档和示例。Desktop 版本从上游清单读取，应用启动器设置 `PI_PACKAGE_DIR`。|
|`src/harness/filesystem/platform/node/embedded-documents.ts`|仍提供上游文档与示例的只读访问。HTML 导出模板和配色文件已位于本仓库的 `assets/export-html/`。|
|`tests/gui/host/changelog-cases.ts`、`tests/gui/frontend/app/welcome/changelog.e2e.ts`|仍有实导入、类型引用或原包文件读取。`vitest.config.ts` 中禁止加载旧包的别名仅覆盖选定的测试项目。|

另一个依赖 `@earendil-works/pi-tui` 用于 `src/harness/session/html.ts` 的导出主题颜色转换。复核 Web 构建映射时，该包仅出现 `dist/colors.js` 和 `dist/oklab.js`，未打入终端交互组件。

## 原审计验证记录

本次审计复核在 Linux 上执行以下定向测试，包含本机回环 SSH。77 个文件通过、2 个文件跳过，共 733 项通过、5 项跳过。归档更新仅修改本目录文档。

```bash
OPI_TEST_SSHD=1 bun run test tests/web tests/desktop tests/gui/host tests/harness/{session,runtime,model-services,tool-defaults,remote-workspaces,stats,skill-context,prompt-resources} --maxWorkers 5
```

同一工作树在入口清理后还通过了类型检查、默认 Web 和 Desktop 构建、远程 worker 构建、Web 本机启动检查及 2 项 Desktop 无窗口集成测试。完整 Vitest 结果为 2588 项通过、27 项跳过。两次 Vitest 覆盖重叠，不重复累计。

未验证移除原包后的干净构建、真实 OAuth、在线订阅和发布服务、原生 Windows 或 WSL 工作区，也未运行可见桌面窗口或全量 E2E。
