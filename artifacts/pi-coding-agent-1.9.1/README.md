# pi-coding-agent 1.9.1 功能去向审计

**当前只验收 WebUI 和 Desktop。** 两端共用会话、模型、工具和工作区运行时。独立 CLI、TUI 及其专用代码已移除。上游终端的参数、管理子命令、交互动作与快捷键不再计作迁移缺口。宿主启动参数、远程 worker 和子代理仍在使用。

**阶段 9 已移除原包依赖。** 见[干净安装、构建与运行记录](../../tests/fixtures/pi-migration/README.md#阶段-9断开安装与打包依赖)。下文和分项清单保留阶段 9 前的审计快照，便于追溯。

复核日期为 2026-12-12。上游为本机安装的 `node_modules/@earendil-works/pi-coding-agent` 1.9.1。仓库按 `3c31d684` 上的当前工作树核对，含尚未提交的入口清理。迁移前基准为 `874395b7`。`TASK.md` 仅作为原迁移背景，涉及终端的旧验收项以当前产品范围为准。

## 分项清单

|清单|核对结果|
|---|---|
|[GUI 入口和工作区](gui.md)|两端启动、远程连接、会话操作、登录、审批、配置与旧数据迁移。|
|[模型、凭据和传输](models.md)|28 项中，13 项移植、1 项替代、7 项部分覆盖、5 项未见去向、2 项明确删除。|
|[会话、上下文、恢复和统计](runtime.md)|46 项中，27 项移植、9 项替代、5 项部分覆盖、4 项未见去向、1 项明确删除。|
|[资源、工具、Codemode 和 MCP](tools.md)|8 个上游工具均有替代路径。4 个内置模块按保留的业务能力核对。|
|[settings.json 逐字段核对](settings.md)|62 个顶层键展开为 88 项。其中 26 项终端专用设置在范围外，35 项有对应路径，7 项部分支持，10 项未见消费，3 项未接通。其余 7 项为元数据、依赖旧包、明确删除或已有取舍。|
|[上游包覆盖索引](index.md)|271 个非 bundle JS 文件、158 个运行时导出、314 个仅类型导出、41 个具名扩展事件、33 个 RPC 命令和 5 份 schema。索引保留上游原名，便于追溯。|

“移植”表示已找到执行路径，“替代”表示由 opi 的实现承接，“部分”表示仍有行为差异。“未见”表示未找到相应路径，“未接通”表示存在声明、迁移或读取代码，但未找到业务消费方。同一行为可能同时出现在多个清单中，不能将各表的差异数相加。

## 旧反例如何处理

此前 8 组反例均以已移除的入口触发。当前按仍可到达的业务重新核对。

|原检查项|当前结论与证据|
|---|---|
|临时密钥、子命令误投、截断文本输出|参数解析、临时密钥覆盖、独立管理命令和文本输出模式均已移除。GUI 的提供方登录、认证取消和模型选择见[模型清单](models.md)。|
|工具过滤|旧参数过滤场景已退出范围。GUI 通过配置、服务及工具开关和分支历史选择工具。[MCP 发现测试](../../tests/gui/host/session/mcp-discovery.test.ts)覆盖迟到、重载、撤回和脚本调用。|
|分支导出、分叉|[日常会话测试](../../tests/gui/host/session/daily-session.test.ts)区分 JSONL 当前分支与 HTML 整树。[多会话测试](../../tests/gui/host/session/multi-session-cases.ts)覆盖用户消息前分叉和保留指定节点。|
|只读操作、存储和恢复|独立查询与会话 ID 前缀选项已移除。[迁移基线](../../tests/gui/host/projection/migration-baseline.test.ts)核对历史读取和旧格式，[分支恢复](../../tests/gui/host/session/branch-resume.test.ts)核对重开续聊。自定义 `sessionDir` 设置另列为未见消费。|

## 仍需核对的差异

- **模型选择**　GUI 可以保存模型范围。新会话初选仍优先恢复历史或采用已配置的默认模型，允许落在范围外。全局思考等级可保存，未见写回单模型偏好的同等操作。
- **配置和数据**　未见对旧凭据、散落的 JSONL 及旧模板目录的完整自动迁移。`branchSummary.skipPrompt`、`enableSkillCommands` 和旧缓存提示字段未见完整消费链。`httpProxy` 与 Desktop 系统代理解析须分别核对。
- **统计和提示**　已有费用合计、保温统计和缓存命中率。按实际响应模型拆分费用、缓存失效重复计费估算和摘要重试进度仍有差异。
- **单独记录的上游能力**　旧 SDK 的延迟响应接口、分享、故障上报和实验性分析未见同等入口，未将它们计为已验证的 GUI 故障。外部插件、通用扩展 UI、第三方动态注册、Pi 包管理、对外 RPC 和 JSON 事件流等沿用原迁移排除项。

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
