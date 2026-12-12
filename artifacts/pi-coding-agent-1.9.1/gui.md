# WebUI 和 Desktop 的功能去向

两端共用 `src/gui/frontend/`、`src/gui/host/` 和 `src/harness/`。这里只核对用户在图形界面中能完成的操作。上游终端的选项、交互命令拼写、按键和渲染细节已退出验收范围。下文路径相对仓库根目录。

## 启动和工作区

|能力|当前行为|仓库证据|
|---|---|---|
|WebUI|`opi-web` 使用 `--host`、`--port`、`--cwd`、`--agent-dir`、`--cert` 和 `--key`。`--cwd` 可传本机目录或远程工作区地址。|`src/web/{main,args}.ts`、`tests/web/web-args.test.ts`|
|Desktop|`--workspace` 和 `--session` 分别打开工作区和会话文件。支持协议链接、文件关联和已有实例接收导航请求。|`src/desktop/app/launch.ts`、`tests/desktop/desktop-launch.test.ts`|
|远程连接|SSH 和 WSL 通过工作区地址连接。WSL 限 Windows 宿主。历史与凭据保存在宿主，文件、Shell 和项目资源按工作区路由。|`src/harness/remote-workspaces/`、`src/remote-worker/`、`tests/gui/host/workspace/ssh-cases.ts`|
|后台进程|子代理和 Discord 协调进程走私有入口。Desktop 后端可在无窗口环境下处理进度和审批。|`src/harness/runtime/{child-entry,invocation}.ts`、`tests/desktop/desktop-runtime.integration.ts`|
|构建|`bun run build` 默认生成 Web 服务和 Desktop 安装包。单独指定平台而未指定应用时构建 Web。远程 worker 单独构建。|`package.json`、`scripts/build.mjs`、[构建参考](../../docs/reference/runtime/build.md)|

## 原有业务在 GUI 的入口

|业务|去向与边界|仓库证据|
|---|---|---|
|新建、选择、恢复、搜索和改名|工作区、会话列表及历史搜索。工作目录丢失时可查看已有历史，发送前检查目录。|`src/gui/host/client.ts`、`src/gui/host/catalog/`、`src/gui/frontend/features/sessions/`|
|会话树、标签、分叉、复制|支持直接切换、按默认或自定义指令总结后切换、标签和从用户消息之前分叉，原文回填输入框。跨工作区复制保留整树，范围与当前分支导出不同。|`src/gui/host/client.ts` 的 `fork`、`src/gui/host/session/execution.ts`、`src/harness/session/manager.ts`|
|导入与导出|导入分配新身份。JSONL 下载仅含当前父链，HTML 下载包含整树和活动叶。导出使用本地模板，颜色解析仍依赖 `pi-tui/dist/colors.js`。|`src/gui/host/session/files.ts`、`src/harness/session/{export,html}.ts`、`tests/gui/host/session/daily-session.test.ts`|
|会话与设置|可编辑设置文件、调整队列和保温策略、重载会话并手动压缩。GUI 外观配置与 HTML 导出主题分开。|`src/gui/frontend/features/sessions/settings.tsx`、`src/gui/host/session/{execution,files}.ts`、[字段清单](settings.md)|
|项目信任|按全局策略和已存决定处理，可保存目录决定或仅本次信任。新建和重载时复核。|`src/harness/runtime/{project-trust,trust-store,open-session}.ts`|
|模型、思考等级与登录|支持选择模型、配置范围、保存默认模型和全局思考等级、登录、取消和注销。常用模型参与回退，单模型默认等级在模型服务中配置。|`src/gui/host/session/{models,login,execution}.ts`、[模型清单](models.md)|
|工具、脚本和 MCP|支持工具预设、分支工具开关、MCP 服务编辑及认证。审批通过结构化弹窗，子代理可向父会话请求审批。|`src/gui/frontend/features/{chat/tools,mcp}/`、`src/gui/host/session/dialogs.ts`、[工具清单](tools.md)|
|统计和版本提示|报告展示全树用量、保温计划、停止原因和费用。宿主只读取 GitHub 上 opi 的 `package.json` 检查版本。设置 `PI_OFFLINE` 或 `PI_SKIP_VERSION_CHECK` 可跳过检查。|`src/gui/frontend/features/reports/stats-report.tsx`、`src/gui/host/{host,version}.ts`|

## 本地诊断

WebUI 和 Desktop 在页面保留最近 10 条异常，可查看和复制错误文本、调用栈及最近操作名称。WebUI 不把页面诊断发给服务器。Desktop 默认只将加载失败、整页渲染失败和渲染进程退出写入本机 `gui-timing.jsonl`。详见 [GUI 诊断](../../docs/reference/gui/diagnostics.md)。

明确删除故障报告上传、为上报生成会话摘要和在线会话分享。保留本地会话导出。

## 配置、环境与旧数据

- `PI_CODING_AGENT_DIR` 指定配置根目录，Web 的 `--agent-dir` 优先。默认 `~/.pi/agent/`。本地会话位于 `sessions/`，远程历史按连接方式分目录。见 `src/harness/session/paths.ts` 和 `src/harness/runtime/workspace.ts`。
- `src/harness/runtime/{settings-file,settings}.ts` 负责全局和可信项目配置合并、旧键转换、文件锁、修改前重读及写入结清。`src/gui/host/session/models.ts` 保存模型设置时检查写入错误。
- `src/harness/runtime/environment.ts` 设置代理标记、默认缓存保留策略，注册 Bun OAuth 与 Bedrock，并清除继承的终端恢复令牌。`PI_OFFLINE` 会阻止模型目录联网刷新。模型 Shell 环境见 `src/harness/shell-tools/runtime/environment.ts`。
- 登录凭据使用 `auth.json`。明确删除 `oauth.json`、`settings.json.apiKeys` 的自动迁移及提示，保留旧文件原样。Radius 登录与全局 MCP 配置分开，见[模型清单](models.md)。
- 旧会话 v1/v2 在读取时迁移。未找到配置根目录散落的 JSONL 或 `commands/` 到 `prompts/` 的等价自动迁移。
- 上游终端品牌动画、键位、全屏与剪贴板控制无需移植。未见上游实验性分析的同等 GUI 入口。
