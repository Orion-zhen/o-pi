# settings.json 逐字段核对

来源为安装包 `schemas/settings.schema.json` 和 `dist/core/settings-*.js`。共 62 个顶层键，展开有固定子属性的对象后得到 88 项。动态映射、数组和联合类型各按一项计算。含旧字段和元数据。这里衡量配置有没有影响行为，移植只代表有对应路径。路径以 `src/harness/` 为基准，`gui/` 从 `src/` 起。终端专用字段保留在上游字段总数内，标为“范围外”，不计入 GUI 功能缺口。原文档保留未知键并不能证明这些键生效。

移植 36 项、范围外 26 项、未见 6 项、部分 5 项、明确删除 11 项、元数据 1 项、原有排除 1 项、既有取舍 2 项。扣除范围外字段后，另有 62 项，含元数据和明确删除项。

|设置|状态|仓库证据或缺口|
|---|---|---|
|`$schema`|元数据|指向 JSON Schema。opi 未提供完整等价的 settings schema。|
|`lastChangelogVersion`|明确删除|更新日志已移除，版本检查无需已读标记。|
|`radiusIntroShown`|范围外|上游终端启动动画。|
|`extensionChangelogVersions`|明确删除|TASK.md 第 8 阶段排除 Pi 包与外部扩展。|
|`defaultProvider`|移植|model-services/selection.ts 与 gui/host/session/models.ts 读取及保存默认提供方和模型。初选与范围的关系单列于 enabledModels。|
|`defaultModel`|移植|model-services/selection.ts 与 gui/host/session/models.ts 读取及保存默认提供方和模型。初选与范围的关系单列于 enabledModels。|
|`defaultThinkingLevel`|移植|model-services/selection.ts 读取全局等级，gui/host/session/models.ts 保存默认模型时写入。|
|`modelThinkingLevels`|明确删除|单模型默认值改用 `models.json` 的 `defaultThinkingLevel`，分支内单独记忆。|
|`transport`|移植|runtime/open-session.ts 传入会话。|
|`sessionShareDestination`|明确删除|随在线会话分享移除。|
|`steeringMode`|移植|runtime/open-session.ts、runtime/settings.ts，支持两类队列策略。|
|`followUpMode`|移植|runtime/open-session.ts、runtime/settings.ts，支持两类队列策略。|
|`theme`|部分|runtime/settings.ts 与 session/html.ts 用于 HTML 导出。GUI 外观由独立配置控制。|
|`compaction.enabled`|移植|runtime/settings.ts 和 runtime/session/recovery.ts，含按模型覆盖的两个 token 预算。|
|`compaction.reserveTokens`|移植|runtime/settings.ts 和 runtime/session/recovery.ts，含按模型覆盖的两个 token 预算。|
|`compaction.keepRecentTokens`|移植|runtime/settings.ts 和 runtime/session/recovery.ts，含按模型覆盖的两个 token 预算。|
|`compaction.modelOverrides`|移植|runtime/settings.ts 和 runtime/session/recovery.ts，含按模型覆盖的两个 token 预算。|
|`branchSummary.reserveTokens`|移植|runtime/session/recovery.ts。|
|`branchSummary.skipPrompt`|明确删除|GUI 的“切换到此处”直接切换，只有主动选择“总结后切换”才打开总结面板。|
|`retry.enabled`|移植|runtime/settings.ts 和 runtime/session/recovery.ts。|
|`retry.maxRetries`|移植|runtime/settings.ts 和 runtime/session/recovery.ts。|
|`retry.baseDelayMs`|移植|runtime/settings.ts 和 runtime/session/recovery.ts。|
|`retry.maxAgentDelayMs`|移植|runtime/settings.ts 和 runtime/session/recovery.ts。|
|`retry.provider.timeoutMs`|移植|runtime/open-session.ts 传到请求。|
|`retry.provider.maxRetries`|移植|runtime/open-session.ts 传到请求。|
|`retry.provider.maxRetryDelayMs`|移植|runtime/open-session.ts 传到请求。|
|`retry.maxDelayMs`|移植|runtime/settings-file.ts 迁到 provider.maxRetryDelayMs，已有新字段优先。|
|`hideThinkingBlock`|范围外|上游终端对思考内容的显示策略。|
|`externalEditor`|范围外|上游终端调用外部编辑器。|
|`shellPath`|部分|runtime/session/bash.ts 接用户 Shell。模型工具走 bindings/shell-tools.ts 和独立工作区配置。|
|`quietStartup`|范围外|上游终端启动输出。|
|`defaultProjectTrust`|移植|runtime/settings.ts 读全局策略，runtime/project-trust.ts 决策。|
|`shellCommandPrefix`|部分|runtime/session/bash.ts 接用户 Shell。模型工具走 bindings/shell-tools.ts 和独立工作区配置。|
|`npmCommand`|明确删除|TASK.md 第 8 阶段排除 Pi 包与外部扩展。|
|`selfUpdateCommand`|原有排除|应用通过重新构建升级，未提供 Pi 自更新流程。|
|`collapseChangelog`|范围外|上游终端更新日志折叠方式。|
|`enableAnalytics`|未见|上游实验性首次设置、分析开关和标识未接入。opi 遥测另有配置。|
|`trackingId`|未见|上游实验性首次设置、分析开关和标识未接入。opi 遥测另有配置。|
|`packages`|明确删除|TASK.md 第 8 阶段排除 Pi 包与外部扩展。|
|`extensions`|部分|外部 TS 加载明确删除。tool-loadout/builtin-source.ts 仍按 builtin 名过滤静态模块。|
|`deviceId`|移植|runtime/settings.ts 的 getOrCreateDeviceId，经 gui/host/session/{execution,login}.ts 接入。|
|`skills`|移植|project-resources/{catalog,markdown-paths}.ts 和 runtime/session-services.ts。|
|`prompts`|移植|project-resources/{catalog,markdown-paths}.ts 和 runtime/session-services.ts。|
|`themes`|范围外|上游终端主题发现路径。HTML 导出只按 theme 名称查找内置或个人 themes/ 目录。|
|`enableSkillCommands`|移植|`runtime/settings.ts` 默认开启，`runtime/commands.ts` 控制补全和命令帮助。关闭后仍可手输命令，不影响模型的技能索引和加载。|
|`terminal.showImages`|范围外|终端协议与显示控制。|
|`terminal.imageWidthCells`|范围外|终端协议与显示控制。|
|`terminal.clearOnShrink`|范围外|终端协议与显示控制。|
|`terminal.showTerminalProgress`|范围外|终端协议与显示控制。|
|`terminal.hyperlinks`|范围外|终端协议与显示控制。|
|`terminal.images`|范围外|终端协议与显示控制。|
|`terminal.trueColor`|范围外|终端协议与显示控制。|
|`images.autoResize`|移植|runtime/session/input.ts、runtime/open-session.ts、session/convert.ts 和 media/。|
|`images.blockImages`|移植|runtime/session/input.ts、runtime/open-session.ts、session/convert.ts 和 media/。|
|`enabledModels`|既有取舍|决定常用菜单与默认模型失效后的回退顺序。等级在模型服务中设置。|
|`defaultTools`|移植|runtime/settings-file.ts、tool-defaults/selection.ts、runtime/session/selection.ts。列表含增减和分支恢复。|
|`doubleEscapeAction`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`treeFilterMode`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`thinkingBudgets.minimal`|移植|runtime/open-session.ts 将整个预算对象传入会话。|
|`thinkingBudgets.low`|移植|runtime/open-session.ts 将整个预算对象传入会话。|
|`thinkingBudgets.medium`|移植|runtime/open-session.ts 将整个预算对象传入会话。|
|`thinkingBudgets.high`|移植|runtime/open-session.ts 将整个预算对象传入会话。|
|`editorPaddingX`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`outputPad`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`autocompleteMaxVisible`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`showHardwareCursor`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`markdown.codeBlockIndent`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`markdown.mermaid`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`warnings.anthropicExtraUsage`|明确删除|不显示 Anthropic 专属警告。额外用量见 `/usage`。|
|`notices.cacheMisses`|明确删除|不估算缓存失效费用。|
|`notices.cacheWarming`|未见|未见对应警告和会话内提示的配置消费。统计、保温、压缩本身另计。|
|`notices.compactionCosts`|未见|未见对应警告和会话内提示的配置消费。统计、保温、压缩本身另计。|
|`notices.reasoningDrops`|未见|未见对应警告和会话内提示的配置消费。统计、保温、压缩本身另计。|
|`codemode.mode`|既有取舍|固定 only，见 tool-loadout/codemode.ts 和 docs/reference/codemode/README.md。|
|`codemode.inlineBudget`|移植|runtime/session/loadout.ts 和 tool-loadout/codemode.ts。|
|`sessionDir`|未见|session/paths.ts 由配置根目录推导 sessions/，runtime/workspace.ts 另行处理远程历史。未读取自定义 sessionDir。|
|`httpProxy`|明确删除|Web 使用环境变量，Desktop 使用 Electron，详见[宿主网络](models.md#宿主网络)。|
|`httpIdleTimeoutMs`|部分|runtime/open-session.ts 用作模型请求 timeoutMs 后备，未统一设置全局连接的头和体空闲时间。|
|`cacheWarming`|移植|runtime/open-session.ts、runtime/cache-warmer.ts，模式及生效范围详见运行时清单。|
|`websocketConnectTimeoutMs`|移植|runtime/open-session.ts。|
|`tuiMode`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`fullscreenExitOutput`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`fullscreenScrollbar`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`fullscreenCopyOnSelect`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`fullscreenWheelScrollLines`|范围外|上游终端交互或渲染设置，GUI 使用独立前端。|
|`queueMode`|移植|runtime/settings-file.ts 将旧值迁入 steeringMode。|
|`websockets`|移植|runtime/settings-file.ts 将旧值迁入 transport。|
|`showCacheMissNotices`|明确删除|不再迁移旧缓存提示。|
