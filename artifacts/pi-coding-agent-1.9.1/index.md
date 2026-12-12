# 安装包覆盖索引

`dist/` 下 271 个非 bundle JavaScript 文件，逐一按职责归组。下表每项省略 .js，路径来自本机文件枚举。一个文件可能提供多项功能，同一功能也可能跨文件。分组用于回查，不表示整组通过。CLI、TUI、RPC 名称在此仅用于定位上游模块，均已退出 opi 的产品范围。bundle 的生成文件不重复计数。当前两端的启动及交互见 [GUI 清单](gui.md)。类型声明、源码映射、主题、图标、模板、vendor 等随对应功能检查。examples 是可选示例，不把示例扩展当成默认内置功能。

|定位|数量|模块|去向|
|---|---:|---|---|
|移除插件 · `cli/`|1|`config-selector`|明确删除，见 TASK.md 非目标。含插件 UI、包清单与加载|
|移除插件 · `core/`|2|`package-manager`、`pi-manifest`|包管理与清单明确删除，本地资源发现见工具清单。|
|内部事件 · `core/`|1|`event-bus`|扩展总线删除，`src/harness/runtime/events.ts` 保留内部 emit/on、取消订阅，没有原 clear 与异步异常隔离。|
|移除插件 · `core/extensions/`|9|`index`、`jiti-loader`、`jiti-static-loader`、`loader`、`pi-ai-extension-view`、`runner`、`types`、`virtual-modules`、`wrapper`|明确删除，见 TASK.md 非目标。含插件 UI、包清单与加载|
|移除插件 · `modes/interactive/components/`|4|`config-selector`、`extension-editor`、`extension-input`、`extension-selector`|明确删除，见 TASK.md 非目标。含插件 UI、包清单与加载|
|移除协议 · `./`|1|`rpc-entry`|明确删除，对外模式、传输和客户端见下表|
|移除协议 · `modes/`|1|`json-event`|明确删除，对外模式、传输和客户端见下表|
|移除协议 · `modes/rpc/`|4|`jsonl`、`rpc-client`、`rpc-mode`、`rpc-types`|明确删除，对外模式、传输和客户端见下表|
|移除包管理 · `./`|1|`package-manager-cli`|包管理命令已明确移除。|
|本地诊断 · `core/`|2|`bug-report`、`crash-log`|由 [GUI 本地诊断](gui.md#本地诊断)替代。保留异常信息、调用栈、手动复制和桌面日志，不生成待提交的报告。|
|移除在线提交 · `core/`|1|`bug-report-upload`|明确删除。诊断信息不自动上传，也不提供手动提交入口。|
|其他诊断 · `core/`|3|`experimental`、`output-guard`、`timings`|未见上游实验性分析入口。终端输出保护和启动计时在范围外。|
|版本检查 · `utils/`|1|`version-check`|`src/gui/host/version.ts` 只读取 opi 公开的版本信息，不发送诊断或会话内容。|
|移除发布功能 · `utils/`|4|`changelog`、`management-http`、`windows-self-update`、`zip`|移除上游更新日志、自更新及配套的管理请求和打包工具。|
|模型与凭据 · `cli/`|7|`auth-check`、`auth-command`、`auth-login`、`auth-logout`、`auth-terminal`、`credential-print`、`list-models`|独立认证命令、凭据输出和模型列表在范围外。GUI 登录及模型选择另计。|
|模型与凭据 · `core/`|19|`auth-guidance`、`auth-storage`、`client-identity`、`http-dispatcher`、`model-config`、`model-registry`、`model-resolver`、`model-runtime`、`models-store`、`pi-ai-schemas`、`preferred-providers`、`provider-composer`、`provider-matching`、`radius`、`radius-mcp`、`remote-catalog-provider`、`resolve-config-value`、`runtime-credentials`、`virtual-models`|模型选择、认证和宿主网络取舍见[模型清单](models.md)。|
|模型与凭据 · `extensions/llama/`|6|`client`、`huggingface`、`index`、`model-kind`、`provider`、`ui`|明确删除专属接入及管理功能。仅保留通用自定义服务。|
|模型与凭据 · `modes/interactive/`|2|`model-catalog-refresh`、`model-search`|终端选择器在范围外。GUI 目录刷新和选择见[模型清单](models.md)。|
|模型与凭据 · `utils/`|1|`pi-user-agent`|含部分和缺口，见模型清单|
|工具与资源 · `core/`|9|`bash-executor`、`exec`、`mcp-config-schema`、`mcp-servers`、`nested-tool-calls`、`prompt-templates`、`resource-loader`、`skills`、`source-info`|静态绑定与替代，见[工具清单](tools.md)|
|工具与资源 · `core/tools/`|16|`bash`、`edit`、`edit-diff`、`file-mutation-queue`、`find`、`grep`、`index`、`ls`、`output-accumulator`、`path-utils`、`powershell`、`read`、`render-utils`、`tool-definition-wrapper`、`truncate`、`write`|静态绑定与替代，见[工具清单](tools.md)|
|工具与资源 · `core/tools/renderers/`|8|`bash`、`edit`、`find`、`grep`、`index`、`ls`、`read`、`write`|终端结果渲染在范围外，GUI 使用结构化工具视图。|
|工具与资源 · `extensions/`|1|`index`|静态绑定与替代，见[工具清单](tools.md)|
|工具与资源 · `extensions/codemode/`|6|`execute`、`execute.lazy`、`index`、`renderer`、`tool`、`worker`|静态绑定与替代，见[工具清单](tools.md)|
|工具与资源 · `extensions/mcp/`|11|`cli`、`cli.lazy`、`config`、`index`、`log`、`oauth`、`resources`、`runtime`、`runtime.lazy`、`tools`、`ui`|服务与认证接入 GUI。独立命令和终端界面在范围外。|
|工具与资源 · `extensions/tool-search/`|2|`index`、`tool`|静态绑定与替代，见[工具清单](tools.md)|
|工具与资源 · `utils/`|14|`child-process`、`exif-orientation`、`frontmatter`、`image-convert`、`image-process`、`image-resize`、`image-resize-core`、`image-resize-worker`、`mime`、`output-files`、`photon`、`shell`、`tool-result-images`、`tools-manager`|静态绑定与替代，见[工具清单](tools.md)|
|界面与导出 · `core/`|6|`footer-data-provider`、`key-id-schema`、`keybindings`、`keybindings-schema`、`session-export`、`slash-commands`|分支导出保留。终端状态栏与按键在范围外，界面操作见 [GUI 清单](gui.md)。|
|界面与导出 · `core/export-html/`|4|`ansi-to-html`、`index`、`template`、`tool-renderer`|导出实现见 `src/harness/session/html.ts` 和 `assets/export-html/`。|
|界面与导出 · `core/export-html/vendor/`|3|`highlight.min`、`marked-cjk-friendly.min`、`marked.min`|保留本地 HTML 导出依赖和许可。|
|移除在线提交 · `modes/interactive/`|2|`bug-report`、`session-share`|明确删除故障提交和在线会话分享。保留本地 JSONL 与 HTML 导出。|
|界面与导出 · `modes/interactive/`|6|`chat-viewport`、`external-editor`、`interactive-mode`、`program-resume-reporter`、`program-status-reporter`、`tui-renderer`|终端主循环与交互在范围外。|
|界面与导出 · `modes/interactive/components/`|46|`armin`、`assistant-message`、`auth-url`、`bash-execution`、`bordered-loader`、`branch-summary-message`、`compaction-summary-message`、`countdown-timer`、`custom-editor`、`custom-entry`、`custom-message`、`diff`、`dynamic-border`、`earendil-announcement`、`easter-egg-3d`、`easter-egg-3d.lazy`、`easter-egg-radius`、`first-time-setup`、`footer`、`index`、`keybinding-hints`、`login-dialog`、`markdown-transform`、`mermaid`、`model-selector`、`oauth-selector`、`pi-logo`、`provider-brand`、`radius-login-selector`、`scoped-models-selector`、`session-selector`、`session-selector-search`、`settings-selector`、`settings-submenu`、`show-images-selector`、`skill-invocation-message`、`status-indicator`、`theme-selector`、`themed-text`、`thinking-selector`、`tool-execution`、`tree-selector`、`trust-selector`、`user-message`、`user-message-selector`、`visual-truncate`|终端组件在范围外。WebUI 和 Desktop 使用共享 React 前端。|
|界面与导出 · `modes/interactive/theme/`|5|`system-theme`、`theme`、`theme-controller`、`theme-schema`、`theme-tokens`|终端主题在范围外。HTML 导出读取配色，GUI 外观单独配置。|
|界面与导出 · `utils/`|9|`ansi`、`clipboard`、`clipboard-command`、`clipboard-image`、`fs-watch`、`git`、`html`、`syntax-highlight`、`wsl`|按用途由 GUI、文件与平台服务承接。终端剪贴板和高亮在范围外。|
|会话与请求 · `core/`|9|`agent-session`、`agent-session-runtime`、`agent-session-services`、`cache-stats`、`cache-warmer`、`messages`、`session-manager`、`system-prompt`、`usage-totals`|旧 XML 技能块的生成与专门展示已删除，见[运行时清单](runtime.md)。|
|会话与请求 · `core/compaction/`|4|`branch-summarization`、`compaction`、`index`、`utils`|压缩、分支总结及重试见[运行时清单](runtime.md)。|
|启动与设置 · `./`|4|`cli`、`config`、`main`、`migrations`|原命令行入口已移除。配置和旧数据迁移见 [GUI 清单](gui.md)。|
|启动与设置 · `bun/`|4|`cli`、`restore-sandbox-env`、`runtime-setup`、`sandbox-env-setup`|Bun 运行环境由 `src/harness/runtime/environment.ts` 与构建脚本初始化。原命令行启动路径在范围外。|
|启动与设置 · `cli/`|8|`agent-dir-arg`、`args`、`file-processor`、`initial-message`、`project-trust`、`session-picker`、`setup`、`startup-ui`|终端选项、初始消息与选择器在范围外。工作区、信任和目录选择由 GUI 承接。|
|启动与设置 · `core/`|8|`defaults`、`project-trust`、`session-cwd`、`settings-defaults`、`settings-diagnostics`、`settings-manager`、`settings-schema`、`trust-manager`|见 [GUI 清单](gui.md)、[设置清单](settings.md)和[运行时](runtime.md)。|
|启动与设置 · `modes/`|2|`diagnostics-stderr`、`print-mode`|独立文本输出和标准错误诊断已随入口移除。|
|启动与设置 · `utils/`|9|`abort`、`flush-stdout`、`json`、`open-browser`、`paths`、`sleep`、`terminal-question`、`text`、`web-url`|终端询问和输出在范围外。通用路径、取消及浏览器交互按使用场景核对。|
|入口与声明 · `./`|1|`index`|组合入口、类型或 SDK 组装，见下表及各业务清单|
|入口与声明 · `core/`|3|`diagnostics`、`index`、`sdk`|组合入口、类型或 SDK 组装，见下表及各业务清单|
|入口与声明 · `modes/`|1|`index`|组合入口、类型或 SDK 组装，见下表及各业务清单|

## SDK 和扩展接口

包清单公开根入口和 `./rpc-entry`，可执行入口为 `pi`。根入口对照 `dist/index.js` 与 `dist/index.d.ts`，含 158 个运行时导出和 314 个仅类型导出。下表是逐名索引。表中所有名字的**对外接口**都未作为 opi 库重新发布，仓库是私有应用。TASK.md 要求断开 SDK，不要求发布等价 SDK。业务逻辑是否保留按相应清单判断，插件工厂与协议类明确删除。仅 SDK 可调用的独立能力若无生产路径，不能算已移植。

|源模块|运行时导出|仅类型|
|---|---|---|
|`./cli/args.ts`|`parseArgs`|`Args`|
|`./config.ts`|`CONFIG_DIR_NAME`、`getAgentDir`、`getDocsPath`、`getExamplesPath`、`getPackageDir`、`getReadmePath`、`VERSION`||
|`./core/agent-session.ts`|`AgentSession`、`parseSkillBlock`|`AgentSessionConfig`、`AgentSessionEvent`、`AgentSessionEventListener`、`ModelCycleResult`、`ParsedSkillBlock`、`PromptOptions`、`SessionStats`|
|`./core/auth-storage.ts`|`readStoredCredential`||
|`./core/cache-warmer.ts`||`CacheWarmingDecision`、`CacheWarmingStatus`|
|`./core/compaction/index.ts`|`calculateContextTokens`、`collectEntriesForBranchSummary`、`compact`、`DEFAULT_COMPACTION_SETTINGS`、`estimateTokens`、`findCutPoint`、`findTurnStartIndex`、`generateBranchSummary`、`generateSummary`、`generateSummaryWithUsage`、`getLastAssistantUsage`、`prepareBranchEntries`、`serializeConversation`、`shouldCompact`|`BranchPreparation`、`BranchSummaryResult`、`CollectEntriesResult`、`CompactionResult`、`CutPointResult`、`FileOperations`、`GenerateBranchSummaryOptions`|
|`./core/event-bus.ts`|`createEventBus`|`EventBus`、`EventBusController`|
|`./core/extensions/index.ts`||`AfterProviderResponseEvent`、`AgentActivityOutcome`、`AgentBeforeSettleEvent`、`AgentBeforeSettleEventResult`、`AgentEndEvent`、`AgentSettledEvent`、`AgentStartEvent`、`AgentToolResult`、`AgentToolUpdateCallback`、`AppKeybinding`、`AutocompleteProviderFactory`、`BashToolCallEvent`、`BeforeAgentStartCustomEvent`、`BeforeAgentStartEvent`、`BeforeAgentStartEventResult`、`BeforeAgentStartUserEvent`、`BeforeProviderHeadersEvent`、`BeforeProviderRequestEvent`、`BeforeProviderRequestEventResult`、`BoundaryContextPreview`、`BoundaryResult`、`BoundaryState`、`BuildSystemPromptOptions`、`CacheWarmingDecisionEvent`、`CacheWarmingDecisionEventResult`、`CompactionEntryDraft`、`CompactOptions`、`ContextEditEntryDraft`、`ContextEvent`、`ContextEventResult`、`ContextUsage`、`ContextWithSystemEvent`、`CustomEntryDraft`、`CustomMessageEntryDraft`、`CustomToolCallEvent`、`EditToolCallEvent`、`EntryRenderer`、`EntryRenderOptions`、`ExecOptions`、`ExecResult`、`ExecuteToolOptions`、`Extension`、`ExtensionActions`、`ExtensionAPI`、`ExtensionCommandContext`、`ExtensionCommandContextActions`、`ExtensionContext`、`ExtensionContextActions`、`ExtensionError`、`ExtensionEvent`、`ExtensionFactory`、`ExtensionFlag`、`ExtensionHandler`、`ExtensionRuntime`、`ExtensionShortcut`、`ExtensionToolContext`、`ExtensionUIContext`、`ExtensionUIDialogOptions`、`ExtensionVirtualModel`、`ExtensionWidgetOptions`、`FindToolCallEvent`、`GrepToolCallEvent`、`InlineExtension`、`InputEvent`、`InputEventResult`、`InputSource`、`KeybindingHints`、`KeybindingsManager`、`LoadExtensionsResult`、`LsToolCallEvent`、`MarkdownMessageType`、`MarkdownTransformContext`、`MarkdownTransformer`、`MarkdownTransformerOptions`、`MarkdownTransformerRegistration`、`McpServersChangeEvent`、`MessageEndEvent`、`MessageEndEventResult`、`MessageRenderer`、`MessageRenderOptions`、`MessageStartEvent`、`MessageUpdateEvent`、`ModelSelectEvent`、`ModelSelectSource`、`NormalizedBuildSystemPromptOptions`、`PowerShellToolCallEvent`、`ProjectTrustContext`、`ProjectTrustEvent`、`ProjectTrustEventDecision`、`ProjectTrustEventResult`、`ProjectTrustHandler`、`ProviderConfig`、`ProviderModelConfig`、`ProviderStreamEvent`、`ReadToolCallEvent`、`RegisteredCommand`、`RegisteredTool`、`ResolvedCommand`、`ResourcesDiscoverEvent`、`ResourcesDiscoverResult`、`SessionBeforeCompactEvent`、`SessionBeforeCompactResult`、`SessionBeforeForkEvent`、`SessionBeforeForkResult`、`SessionBeforeSwitchEvent`、`SessionBeforeSwitchResult`、`SessionBeforeTreeEvent`、`SessionBeforeTreeResult`、`SessionBoundaryDraft`、`SessionCompactEvent`、`SessionCompactFailedEvent`、`SessionInfoChangedEvent`、`SessionShutdownEvent`、`SessionStartEvent`、`SessionTreeEvent`、`SlashCommandInfo`、`SlashCommandSource`、`SourceInfo`、`SystemPromptModel`、`TerminalInputHandler`、`ThinkingLevelSelectEvent`、`ToolAnnotations`、`ToolCallEvent`、`ToolCallEventResult`、`ToolDefinition`、`ToolExecutionEndEvent`、`ToolExecutionMode`、`ToolExecutionStartEvent`、`ToolExecutionUpdateEvent`、`ToolExposure`、`ToolInfo`、`ToolLoadout`、`ToolLoadoutChanges`、`ToolNamespace`、`ToolRendererResolver`、`ToolRenderers`、`ToolRenderResultOptions`、`ToolResultEvent`、`ToolResultEventResult`、`TurnEndEvent`、`TurnEndEventResult`、`TurnStartEvent`、`UIPromptEndEvent`、`UIPromptKind`、`UIPromptStartEvent`、`UsageRecord`、`UserBashEvent`、`UserBashEventResult`、`WidgetPlacement`、`WorkingIndicatorOptions`、`WriteToolCallEvent`|
|`./core/extensions/index.ts`|`createExtensionRuntime`、`defineTool`、`discoverAndLoadExtensions`、`ExtensionRunner`、`isBashToolResult`、`isEditToolResult`、`isFindToolResult`、`isGrepToolResult`、`isLsToolResult`、`isPowerShellToolResult`、`isReadToolResult`、`isToolCallEventType`、`isWriteToolResult`、`wrapRegisteredTool`、`wrapRegisteredTools`||
|`./core/footer-data-provider.ts`||`ReadonlyFooterDataProvider`|
|`./core/mcp-servers.ts`||`RegisteredMcpServer`|
|`./core/messages.ts`|`convertToLlm`||
|`./core/model-registry.ts`|`ModelRegistry`||
|`./core/model-resolver.ts`|`resolveCliModel`、`resolveModelScopeWithDiagnostics`|`ModelScopeDiagnostic`、`ResolveCliModelResult`、`ResolveModelScopeResult`、`ScopedModel`|
|`./core/model-runtime.ts`|`CredentialSynchronizationError`、`ModelRuntime`|`CreateModelRuntimeOptions`、`CredentialSynchronizationOperation`、`ModelRuntimeAuthOverrides`|
|`./core/package-manager.ts`||`PackageInstallFailure`、`PackageManager`、`PathMetadata`、`ProgressCallback`、`ProgressEvent`、`ResolvedPaths`、`ResolvedResource`|
|`./core/package-manager.ts`|`DefaultPackageManager`||
|`./core/resource-loader.ts`||`ResourceCollision`、`ResourceDiagnostic`、`ResourceLoader`|
|`./core/resource-loader.ts`|`DefaultResourceLoader`、`loadProjectContextFiles`||
|`./core/sdk.ts`|`AgentSessionRuntime`、`createAgentSession`、`createAgentSessionFromServices`、`createAgentSessionRuntime`、`createAgentSessionServices`、`createBashTool`、`createCodingTools`、`createEditTool`、`createFindTool`、`createGrepTool`、`createLsTool`、`createPowerShellTool`、`createReadOnlyTools`、`createReadTool`、`createWriteTool`|`AgentSessionRuntimeDiagnostic`、`AgentSessionServices`、`CreateAgentSessionFromServicesOptions`、`CreateAgentSessionOptions`、`CreateAgentSessionResult`、`CreateAgentSessionRuntimeFactory`、`CreateAgentSessionRuntimeResult`、`CreateAgentSessionServicesOptions`、`PromptTemplate`|
|`./core/session-manager.ts`|`buildContextEntries`、`buildSessionContext`、`buildSessionProjection`、`CURRENT_SESSION_VERSION`、`getLatestCompactionEntry`、`migrateSessionEntries`、`parseSessionEntries`、`SessionManager`、`sessionEntryToContextMessages`|`BranchSummaryEntry`、`CompactionEntry`、`ContextEditableContent`、`ContextEditEntry`、`CustomEntry`、`CustomMessageEntry`、`FileEntry`、`ModelChangeEntry`、`NewSessionOptions`、`ProjectedSessionEntry`、`SessionContext`、`SessionEntry`、`SessionEntryBase`、`SessionHeader`、`SessionInfo`、`SessionInfoEntry`、`SessionMessageEntry`、`SessionProjection`、`SessionTreeNode`、`ThinkingLevelChangeEntry`|
|`./core/settings-manager.ts`|`SettingsManager`|`CacheWarmingMode`、`CompactionModelOverride`、`CompactionSettings`、`DefaultProjectTrust`、`FullscreenExitOutput`、`ImageSettings`、`PackageSource`、`QuietStartup`、`RetrySettings`、`SettingsManagerCreateOptions`、`TuiMode`|
|`./core/skills.ts`|`formatSkillsForPrompt`、`loadSkills`、`loadSkillsFromDir`|`LoadSkillsFromDirOptions`、`LoadSkillsResult`、`Skill`、`SkillFrontmatter`|
|`./core/source-info.ts`|`createSyntheticSourceInfo`||
|`./core/tools/edit-diff.ts`|`generateDiffString`、`generateUnifiedPatch`|`EditDiffResult`|
|`./core/tools/index.ts`|`createBashToolDefinition`、`createEditToolDefinition`、`createFindToolDefinition`、`createGrepToolDefinition`、`createLocalBashOperations`、`createLocalPowerShellOperations`、`createLsToolDefinition`、`createPowerShellToolDefinition`、`createReadToolDefinition`、`createWriteToolDefinition`、`DEFAULT_MAX_BYTES`、`DEFAULT_MAX_LINES`、`formatSize`、`truncateHead`、`truncateLine`、`truncateTail`、`withFileMutationQueue`|`BashOperations`、`BashSpawnContext`、`BashSpawnHook`、`BashToolDetails`、`BashToolInput`、`BashToolOptions`、`EditOperations`、`EditToolDetails`、`EditToolInput`、`EditToolOptions`、`FindOperations`、`FindToolDetails`、`FindToolInput`、`FindToolOptions`、`GrepOperations`、`GrepToolDetails`、`GrepToolInput`、`GrepToolOptions`、`LsOperations`、`LsToolDetails`、`LsToolInput`、`LsToolOptions`、`PowerShellOperations`、`PowerShellSpawnContext`、`PowerShellSpawnHook`、`PowerShellToolDetails`、`PowerShellToolInput`、`PowerShellToolOptions`、`ReadOperations`、`ReadToolDetails`、`ReadToolInput`、`ReadToolOptions`、`ToolsOptions`、`TruncationOptions`、`TruncationResult`、`WriteOperations`、`WriteToolInput`、`WriteToolOptions`|
|`./core/tools/render-utils.ts`|`formatReadLineRange`||
|`./core/trust-manager.ts`|`hasTrustRequiringProjectResources`、`ProjectTrustStore`|`ProjectTrustDecision`、`ProjectTrustStoreEntry`、`ProjectTrustUpdate`|
|`./core/virtual-models.ts`|`VIRTUAL_MODEL_STATE_ENTRY`|`ModelRoute`、`ModelRouteReason`、`ModelRouteRequest`、`VirtualModelDefinition`、`VirtualModelStateData`|
|`./extensions/codemode/index.ts`|`createCodemodeExtension`|`CodemodeExtensionOptions`|
|`./extensions/codemode/tool.ts`||`CodemodeStoreEntryData`、`CodemodeToolDetails`|
|`./extensions/mcp/config.ts`||`LoadedMcpConfig`、`McpExposure`、`McpServerConfig`、`McpServerEntry`|
|`./extensions/mcp/index.ts`|`createMcpExtension`|`McpExtensionOptions`、`McpTransportFactory`|
|`./extensions/tool-search/index.ts`|`createToolSearchExtension`||
|`./main.ts`|`main`|`MainOptions`|
|`./modes/index.ts`|`InteractiveMode`、`RpcClient`、`runPrintMode`、`runRpcMode`|`InteractiveModeOptions`、`JsonAgentSessionEvent`、`ModelInfo`、`PrintModeOptions`、`RpcClientOptions`、`RpcCommand`、`RpcEventListener`、`RpcExtensionUIRequest`、`RpcExtensionUIResponse`、`RpcResponse`、`RpcSessionState`|
|`./modes/interactive/components/index.ts`|`ArminComponent`、`AssistantMessageComponent`、`BashExecutionComponent`、`BorderedLoader`、`BranchSummaryMessageComponent`、`CompactionSummaryMessageComponent`、`CustomEditor`、`CustomMessageComponent`、`DynamicBorder`、`ExtensionEditorComponent`、`ExtensionInputComponent`、`ExtensionSelectorComponent`、`FooterComponent`、`keyHint`、`keyText`、`LoginDialogComponent`、`ModelSelectorComponent`、`OAuthSelectorComponent`、`rawKeyHint`、`renderDiff`、`SessionSelectorComponent`、`SettingsSelectorComponent`、`ShowImagesSelectorComponent`、`SkillInvocationMessageComponent`、`ThemeSelectorComponent`、`ThinkingSelectorComponent`、`ToolExecutionComponent`、`TreeSelectorComponent`、`truncateToVisualLines`、`UserMessageComponent`、`UserMessageSelectorComponent`|`CustomEditorOptions`、`RenderDiffOptions`、`SettingsCallbacks`、`SettingsConfig`、`ToolExecutionOptions`、`VisualTruncateResult`|
|`./modes/interactive/theme/theme.ts`|`getLanguageFromPath`、`getMarkdownTheme`、`getSelectListTheme`、`getSettingsListTheme`、`highlightCode`、`initTheme`、`Theme`|`ThemeAppearance`、`ThemeBg`、`ThemeColor`、`ThemeStyle`、`ThemeToken`|
|`./utils/clipboard.ts`|`copyToClipboard`||
|`./utils/frontmatter.ts`|`parseFrontmatter`、`stripFrontmatter`||
|`./utils/image-convert.ts`|`convertToPng`||
|`./utils/image-resize.ts`|`formatDimensionNote`、`resizeImage`|`ResizedImage`|
|`./utils/mime.ts`|`detectSupportedImageMimeTypeFromFile`||
|`./utils/shell.ts`|`getPowerShellConfig`、`getShellConfig`、`SHELL_COMMAND_ENV_VAR`|`ShellConfig`|

### 明确删除的扩展能力

`core/extensions/types.d.ts` 的 41 个具名事件订阅入口均按 TASK.md 删除。应用内部事件、工具执行与消息投影各自保留业务逻辑。

`project_trust`、`resources_discover`、`session_start`、`session_info_changed`、`session_before_switch`、`session_before_fork`、`session_before_compact`、`session_compact`、`session_compact_failed`、`session_shutdown`、`mcp_servers_change`、`session_before_tree`、`session_tree`、`context`、`context_with_system`、`cache_warming_decision`、`before_provider_request`、`before_provider_headers`、`after_provider_response`、`provider_stream_event`、`before_agent_start`、`agent_start`、`agent_end`、`agent_before_settle`、`agent_settled`、`ui_prompt_start`、`ui_prompt_end`、`turn_start`、`turn_end`、`message_start`、`message_update`、`message_end`、`tool_execution_start`、`tool_execution_update`、`tool_execution_end`、`model_select`、`thinking_level_select`、`tool_call`、`tool_result`、`user_bash`、`input`

|接口|随通用扩展运行时移除的方法和属性|
|---|---|
|`ExtensionAPI`|`on`、`registerTool`、`registerCommand`、`registerShortcut`、`registerFlag`、`getFlag`、`registerMessageRenderer`、`registerMarkdownTransformer`、`registerEntryRenderer`、`registerToolRenderer`、`sendMessage`、`sendUserMessage`、`appendEntry`、`appendUsage`、`setSessionName`、`getSessionName`、`setLabel`、`exec`、`getActiveTools`、`getAllTools`、`getSettings`、`setActiveTools`、`getCommands`、`setModel`、`getThinkingLevel`、`setThinkingLevel`、`registerProvider`、`unregisterProvider`、`registerMcpServer`、`unregisterMcpServer`、`getMcpServers`、`registerVirtualModel`、`unregisterVirtualModel`、`events`|
|`ExtensionContext`|`ui`、`mode`、`hasUI`、`cwd`、`sessionManager`、`modelRegistry`、`model`、`scopedModels`、`thinkingLevel`、`isIdle`、`isProjectTrusted`、`signal`、`abort`、`hasPendingMessages`、`shutdown`、`getContextUsage`、`compact`、`getSystemPrompt`|
|`ExtensionCommandContext`|`getSystemPromptOptions`、`waitForIdle`、`newSession`、`fork`、`navigateTree`、`switchSession`、`reload`|
|`ExtensionUIContext`|`select`、`confirm`、`input`、`notify`、`onTerminalInput`、`setStatus`、`setWorkingMessage`、`setWorkingVisible`、`setWorkingIndicator`、`setHiddenThinkingLabel`、`setWidget`、`setFooter`、`setHeader`、`setTitle`、`custom`、`pasteToEditor`、`setEditorText`、`getEditorText`、`editor`、`addAutocompleteProvider`、`setEditorComponent`、`getEditorComponent`、`theme`、`getAllThemes`、`getTheme`、`setTheme`、`getToolsExpanded`、`setToolsExpanded`|

### 明确删除的 RPC 和 JSON

`modes/rpc/rpc-types.d.ts` 的 33 个命令名与 `docs/rpc-commands.md` 交叉核对一致。下列命令的 **Pi RPC 调用方式**均删除，业务操作见[运行时](runtime.md)、[模型](models.md)和 [GUI 清单](gui.md)。

`prompt`、`steer`、`follow_up`、`abort`、`clear_queue`、`new_session`、`get_state`、`set_model`、`cycle_model`、`get_available_models`、`set_thinking_level`、`cycle_thinking_level`、`get_available_thinking_levels`、`set_steering_mode`、`set_follow_up_mode`、`compact`、`set_auto_compaction`、`set_auto_retry`、`abort_retry`、`bash`、`abort_bash`、`get_session_stats`、`export_html`、`switch_session`、`fork`、`clone`、`get_fork_messages`、`get_entries`、`get_tree`、`get_last_assistant_text`、`set_session_name`、`get_messages`、`get_commands`

`docs/rpc-extension-ui.md` 的 select、confirm、input、editor、notify、setStatus、setWidget、setTitle、set_editor_text 及回答与取消信封一并删除。包括请求 ID、换行分帧、响应、事件订阅、错误、RPC 客户端、`./rpc-entry`、JSON 模式首行会话头和后续事件。GUI、子代理、远程 worker 和 JSONL 存储未归入删除项。

## 交叉检查

- `keybindings.schema.json` 有 91 个顶层属性。上游终端键位不进入 GUI 验收。
- `mcp.schema.json` 有 3 个顶层属性。字段为 `$schema`、`mcpServers`、`autoEnableCodemode`。具体装配见对应功能清单。
- `models.schema.json` 有 2 个顶层属性。字段为 `$schema`、`providers`。具体装配见对应功能清单。
- `settings.schema.json` 有 62 个顶层属性。见 [settings 逐项核对](settings.md)。
- `theme.schema.json` 有 6 个顶层属性。HTML 导出使用 `vars`、`colors` 和 `export`，其余终端主题行为在范围外。

包内 43 篇 Markdown 文档用于反查入口。平台指南、使用场景和示例不重复累计。

`cli-integration.md`、`cli.md`、`codemode.md`、`compaction.md`、`configuration.md`、`containerization.md`、`custom-provider.md`、`environment-variables.md`、`extensions.md`、`how-pi-works.md`、`index.md`、`json.md`、`keybindings.md`、`llama-cpp.md`、`mcp.md`、`message-types.md`、`models-configuration.md`、`models.md`、`nvidia-rtx-llama-cpp.md`、`packages.md`、`prompt-templates.md`、`providers.md`、`quickstart.md`、`rpc-commands.md`、`rpc-extension-ui.md`、`rpc.md`、`sdk.md`、`security.md`、`session-format.md`、`sessions.md`、`settings.md`、`shell-aliases.md`、`skills.md`、`slash-commands.md`、`subscriptions.md`、`terminal-setup.md`、`termux.md`、`themes.md`、`tmux.md`、`tui.md`、`usage.md`、`virtual-models.md`、`windows.md`
