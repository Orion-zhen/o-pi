# 资源、工具和内置模块

上游路径从安装包 `dist/` 算起。仓库路径默认从 `src/harness/` 算起。`extensions/index.js` 的四个内置模块都有静态接入点，不能与外部插件一起归入删除。以下按能力核对，不把独立依赖内部的实现当成本库提供的功能。

## 资源

|上游能力|结论|仓库路径及差异|
|---|---|---|
|`core/resource-loader.js` 用户和项目来源，发现、重载、去重、冲突诊断|替代|`project-resources/catalog.ts`、`runtime/session-services.ts` 按真实路径去重。同名冲突按名称列出生效和忽略的文件，重载更新通知。可信远端项目技能优先于同名个人技能。|
|原资源来源菜单|明确删除|GUI 在补全提示和 `/help` 中显示技能和模板的来源、原始路径，见 `runtime/commands.ts`。|
|`core/package-manager.js` 本地资源路径的相对根、glob、排除与强制开关|改接|`project-resources/markdown-paths.ts`、`tool-loadout/builtin-source.ts`。支持 Markdown、!、+、-、路径匹配和内置名称过滤。npm、git 包解析、安装和包清单筛选明确删除。导出主题单独处理。|
|`core/skills.js`、`utils/frontmatter.js` 的技能目录、SKILL.md、独立文件、祖先 .agents 与忽略规则|移植|`project-resources/{catalog,frontmatter,markdown-paths}.ts`、`skill-context/local-skills.ts`。读取个人与可信项目源，防目录循环，处理 .gitignore、.ignore、.fdignore，校验名称、描述及禁用模型调用。|
|技能摘要、相对引用、手动加载、模型调用、重开|替代|`skill-context/{loader,executor,state,commands}.ts`、`bindings/skill-context.ts`、`runtime/session/input.ts`。补全、手动加载和模型索引共用技能选择逻辑。单独加载不触发新回合。旧 XML 技能块[明确删除](runtime.md)。|
|`enableSkillCommands` 技能命令发现|移植|默认开启。关闭后仅隐藏 `/skill:name` 补全和帮助条目，仍可手输。见[配置清单](settings.md)。|
|`core/prompt-templates.js` 描述与参数提示、引号转义、$1 等位置参数、$@、$ARGUMENTS、默认值与切片|移植|`prompt-resources/template.ts`、`runtime/session/input.ts`。全局和可信项目、显式目录、自动文件发现与展开有对应。|
|`core/system-prompt.js`、`core/resource-loader.js` 的 AGENTS、CLAUDE、SYSTEM 与 APPEND_SYSTEM|原有替代|`system-prompt/{local,context-files,project-context,service}.ts`。普通祖先指令与信任限制的 .pi 系统文件分开。变更与历史见[运行时](runtime.md)。|
|外部 TS/JS 插件、发现事件、jiti、虚拟模块、工具覆盖、动态注册与卸载、通用 UI|明确删除|`TASK.md` 非目标、第 8 阶段。保留静态内置模块开关。接口和事件见[索引](index.md)。|

## 八个内置工具

上游 `core/tools/index.js` 有八个名字。当前经 `runtime/session/workspace-tools.ts`、`bindings/{file-tools,shell-tools}.ts` 接入 opi 原有工具。以下八个均有替代路径，差异是宿主替换前已有的 opi 工具契约。旧参数、结果格式、预算和错误文本不能据此认定完全兼容。

|工具|上游能力与差异|仓库证据|
|---|---|---|
|read|文本、图片、按 offset/limit 分段。opi 改用 lines 选区并处理 PDF、文件观察、图片限制。|`file-tools/read/{schema,tool}.ts`、`media/`|
|edit|一组 oldText/newText 精确替换、匹配冲突、差异与定位。opi 使用 edits 中的 old/new 和已观察快照。|`file-tools/edit/{schema,command,matches,validation}.ts`|
|write|创建、覆盖和目录处理，沿用 path/content。写前检查和写后呈现由 opi 负责。|`file-tools/write/{schema,command}.ts`、`filesystem/services/mutation.ts`|
|grep|正则、字面、范围和 glob。改用 query、mode、多个 path，未保留 ignoreCase、context、limit 同名选项。|`file-tools/grep/schema.ts`、`docs/reference/file-tools/grep.md`|
|find|按 glob 找路径。改用 query、多个 path、可选 glob 和排序，无原 pattern、limit 接口。|`file-tools/find/schema.ts`、`docs/reference/file-tools/find.md`|
|ls|目录条目和类型。保留 path，未提供旧 limit。|`file-tools/ls/{schema,command}.ts`|
|bash|命令、超时、实时输出、退出状态、取消、长输出保存。opi 支持 workdir 和独立预算。用户 !、!! 走另一条路径。|`bindings/shell-tools.ts`、`shell-tools/runtime/`、`runtime/session/bash.ts`|
|powershell|Windows 工作区支持，与 Bash 共享执行契约。其他平台保留目录元数据，无本机执行器。|`shell-tools/runtime/platform.ts`、`runtime/session/tool-catalog.ts`、`runtime/shell-config.ts`|

|共用能力|去向|
|---|---|
|路径、变更串行化、diff、截断、完整输出、GUI 呈现|`core/tools/{file-mutation-queue,edit-diff,path-utils,truncate,output-accumulator,renderers/}` 由 `filesystem/services/mutation.ts`、`filesystem/platform/node/mutation-queue.ts`、`file-tools/`、`shell-tools/output/`、`src/gui/frontend/features/chat/tools/` 等替代。`utils/tools-manager.js` 的 fd/rg 检测、下载及解压未复刻，搜索由 opi 自行实现。|
|图片格式识别、方向、转换、缩放、worker、工具结果图片和尺寸提示|`utils/{exif-orientation,image-*,photon,mime,tool-result-images}.js` 对 `media/`、`runtime/session/input.ts`、`runtime/session/loadout.ts`。图片屏蔽在模型投影处理，磁盘原文另存。|
|本地或远端执行、校验、审批、结果、进度、嵌套处理|`runtime/session/{workspace-tools,loadout,nested-tool-calls}.ts`、`bindings/{register-tool,approval-gate}.ts`。复用工作区路由，保留父子调用 ID、进度、嵌套变更和用量。外部 exec、spawnHook、自定义操作对象作为 SDK 注入接口不再开放。|
|编码/只读工厂、默认工具、分支恢复、重新加载、模型声明与可调用集|`core/sdk.js`、`core/agent-session.js` 对 `tool-defaults/{selection,controller,presets}.ts`、`runtime/session/{selection,loadout}.ts`。默认集合、修饰、历史 system 与压缩快照、预设、显隐和工具变化已接。SDK 工厂不对外提供。|

## 内置模块

|模块与行为|结论及证据|
|---|---|
|llama.cpp|明确删除专属服务。通用自定义接入见[模型清单](models.md)。|
|Codemode 的脚本声明、语法、默认关闭、内联预算、直接和仅脚本调用|`tool-loadout/codemode.ts`、`runtime/session/{tool-catalog,loadout}.ts`。固定 only，model-only 操作仍可直调。行为约定见[脚本工具参考](../../docs/reference/codemode/README.md)。|
|脚本调度、取消、超时、worker 限额与回收、输出上限|`codemode/execute.ts`、`codemode/{resources,output,output-file}.ts`。接入独立沙箱。包括 @options 的 timeout_ms 和 max_output_tokens、共享名额和等待、失败或取消、长输出和图片文件。|
|tools、text、image、console、return、exit、api、ALL_TOOLS、searchTools、describeTool、describeNamespace|`codemode/execute.ts` 构造可调用目录、工具签名与命名空间，接入脚本全局对象和输出。脚本发现不激活直接工具。结构化值优先，普通错误变异常。仅审宿主接入。|
|store/load 及失败回滚、删除、分支恢复|`codemode/execute.ts` 读分支和成功提交。`tests/harness/runtime/codemode-models.test.ts` 有存储调用，未据此推断所有失败回滚场景都经过验证。|
|models.getModelsOfType、getAvailableOfType、getModelOfType、classify、generateImages|`codemode/models.ts` 与 `codemode/execute.ts`。保留类型检查、并发管理、图片、用量与未展示提示。|
|tool_search|`tool-loadout/{search,search-tool}.ts`。BM25、查询和 limit 校验、命名空间、未载入候选、下一请求声明和无候选隐藏。脚本改用 api。|
|MCP 配置与传输|`workspace/mcp/{config,validate,transport,connection}.ts`。全局和可信项目、覆盖字段限制、命名冲突、stdio、流式 HTTP、参数、环境、cwd、请求头、认证来源和协议协商。旧 codemode-deferred 别名保留。|
|MCP 认证、重连、撤销、日志|`workspace/mcp/{oauth,credential-file,command,connection,log}.ts`。OAuth 客户端设置、回调或粘贴、取消、凭据文件锁、提供方 token、重连、注销、日志轮换有对应。Radius 通过全局 MCP 表单设置 `auth.provider`，登录后不再单独提示配置。|
|MCP 工具、命名空间、资源、图片和超长结果|`workspace/mcp/{definition,tools,resources}.ts`。工具参数与输出映射、命名、内容限制、文件输出、list_mcp_resources、list_mcp_resource_templates、read_mcp_resource，含游标和错误。|
|MCP 连接迟到、列表改变、撤回、登录状态、会话关闭|`workspace/mcp/session.ts`、`runtime/session/mcp.ts`。直连候选首轮有限等待，按需等待、重建目录、重新授权与释放。|
|MCP 暴露策略及分支开关|`workspace/mcp/{validate,choices,selection}.ts`。服务级、单工具、通配、direct/deferred/codemode/hidden、不可直接声明的 schema 和分支恢复。autoEnableCodemode 不切换模式是既有取舍，见 `docs/reference/mcp/README.md`。|
|`/mcp` 管理界面|`src/gui/frontend/features/mcp/` 提供服务配置和暴露方式编辑，`src/gui/host/session/execution.ts` 接收服务开关。`workspace/mcp/command.ts` 处理登录、注销和重连。独立管理子命令已移除。|

## GUI 工具选择的验证范围

当前验证以设置、会话分支和服务开关为准。旧命令行的允许列表、排除模式及关闭 MCP 参数已移除。其探针不能证明 GUI 服务开关存在绕过。

|测试文件|已覆盖的业务|
|---|---|
|`tests/harness/tool-defaults/session.test.ts`|配置排除搜索、重载保留选择、空工具分支恢复。|
|`tests/gui/host/session/mcp-discovery.test.ts`|迟到目录、按叶恢复服务开关、工具撤回、脚本专用声明、搜索候选和图片转交。|
|`tests/gui/host/session/mcp-tools.test.ts`、`tests/gui/host/session/mcp-auth.test.ts`|服务和工具管理、认证与连接生命周期。|
|`tests/gui/host/session/script-directory.test.ts`|脚本读写、批准、拒绝、取消和超时。|
