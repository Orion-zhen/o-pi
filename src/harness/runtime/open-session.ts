import type { McpPresentation } from "../session/tools/mcp.ts";
import type { TitlePresentation } from "../session/auto-title/session.ts";
import type { Agent } from "@earendil-works/pi-agent-core";
import { PI_ATTRIBUTION, type ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import type { SessionStartEvent } from "../session/events.ts";
import { resolveModelScope } from "../models/selection/scope.ts";
import { WorkspaceSettings } from "../session/settings/workspace.ts";
import { loadWorkspaceServices, type WorkspaceServices } from "./session-services.ts";
import { CacheWarmer } from "../models/requests/cache-warmer.ts";
import { WorkspaceSession } from "../session/workspace-session.ts";
import type { WorkspaceToolPresentation } from "../session/tools/execution.ts";
import { PI_BASELINE_VERSION } from "../platform/pi-version.ts";
import { createAssistantPerformanceTracker } from "../observability/message-performance/tracker.ts";
import { remoteRequestMessages } from "./workspace-bindings/remote/request-messages.ts";
import { speedPayload } from "../models/codex-speed/state.ts";
import { SessionModelConfig } from "../models/config/session-config.ts";
import type { ModelsConfig } from "../models/config/schema.ts";
import { selectSessionModel } from "../models/selection/session.ts";
import type { SessionManager } from "../session/history/manager.ts";
import { DEFAULT_TOOL_NAMES } from "../tools/defaults/selection.ts";
import { createSessionAgent } from "../session/turn/agent.ts";

import { ProjectTrust } from "../workspace/trust/project.ts";
import { getAgentDir } from "../platform/storage/agent-paths.ts";
import { TelemetryService } from "../observability/telemetry/service.ts";

import type { HarnessWorkspace } from "../session/workspace.ts";
import { localSession } from "./workspace-bindings/local.ts";
import { createRemoteSession } from "./workspace-bindings/remote/session.ts";
import type { RemoteWorkspace } from "../workspace/remote/workspace.ts";
import { localSessionPrompt } from "../context/system-prompt/local.ts";
import { WorkspaceResources } from "../context/resources/catalog.ts";
import type { SessionPresentation } from "../session/observers.ts";
import { isRemoteHistoryDir } from "./workspace-bindings/location.ts";

interface OpenSessionOptions {
	title: TitlePresentation;
	mcp: McpPresentation;
	trust: Map<string, boolean>;
	selectTrust(title: string, choices: string[]): Promise<string | undefined>;
	remote: RemoteWorkspace | undefined;
	signal: AbortSignal;
	event: SessionStartEvent;
	cachedScope: string[] | undefined;
	presentation: WorkspaceToolPresentation;
	sessionPresentation?: SessionPresentation;
	profilePrompt?: string;
	selection?: import("../models/selection/session.ts").InitialSelection;
	onModels(config: ModelsConfig | undefined, error?: string): void;
}

/** 界面先挂载信任交互，再打开工作区。每次恢复或重建只创建一个 Agent。 */
export async function openWorkspaceSession(sessionManager: SessionManager, options: OpenSessionOptions) {
	const { remote, signal, cachedScope } = options;
	signal.throwIfAborted();
	const cwd = sessionManager.getCwd();
	const agentDir = getAgentDir();
	const remoteHistory = isRemoteHistoryDir(sessionManager.getSessionDir() || cwd);
	if (remoteHistory !== !!remote) throw new Error("会话与工作区执行端不匹配。");
	const workspace = remote
		? createRemoteSession(remote, cwd, options.profilePrompt)
		: localSession({ sharedLsp: !!options.sessionPresentation, prompt: localSessionPrompt(options.profilePrompt) });
	const projectTrust = new ProjectTrust(options.trust, options.selectTrust, signal, remote);
	const settingsManager = await WorkspaceSettings.open(cwd, projectTrust, signal);
	const resources = new WorkspaceResources();
	const telemetry = new TelemetryService(workspace.gitRevision);
	const modelConfig = new SessionModelConfig(options.onModels);
	await modelConfig.reload();
	signal.throwIfAborted();
	const services = await loadWorkspaceServices(cwd, agentDir, modelConfig, settingsManager, signal, !remoteHistory, workspace, resources);
	const models = services.modelRuntime;
	function resolveScopes() {
		const defaults = settingsManager.getGlobalSettings().enabledModels ?? [];
		const patterns = settingsManager.getEnabledModels() ?? [];
		const available = models.getAvailableSnapshot();
		const defaultScope = resolveModelScope(defaults, available);
		const scope = patterns.length === defaults.length && patterns.every((pattern, index) => pattern === defaults[index])
			? defaultScope : resolveModelScope(patterns, available);
		return { scope, defaultScope };
	}
	const { scope, defaultScope } = resolveScopes();
	const favorites = cachedScope ? resolveModelScope(cachedScope, models.getAvailableSnapshot()) : scope;
	const selection = selectSessionModel(sessionManager, settingsManager, models, favorites.scopedModels[0], options.selection);
	signal.throwIfAborted();

	const { session, warning } = bindWorkspaceSession(services, sessionManager, selection, workspace, telemetry, modelConfig, options);
	const diagnostics = [...services.diagnostics, ...favorites.diagnostics,
		...(warning ? [{ type: "warning" as const, message: warning }] : []),
	];
	const systemPrompt = () => session.readSystemPrompt();
	return { cwd, workspace, session, services, telemetry, systemPrompt, scope, defaultScope, resolveScopes, diagnostics, async reload(signal: AbortSignal) {
		const trusted = await projectTrust.known(cwd) ?? await projectTrust.decide(cwd, settingsManager.getDefaultProjectTrust());
		signal.throwIfAborted();
		settingsManager.setProjectTrusted(trusted);
		await session.reload(signal);
		return resolveScopes();
	}, async dispose() {
		try {
			await session.abort();
			await session.mcp.close();
			await session.bindings.close("quit");
		} finally {
			session.dispose();
			await Promise.all([services.modelRuntime.settleCredentialWrites(), settingsManager.flush()]);
		}
	} };
}

function bindWorkspaceSession(services: WorkspaceServices, manager: SessionManager, selection: ReturnType<typeof selectSessionModel>, workspace: HarnessWorkspace,
	telemetry: TelemetryService, modelConfig: SessionModelConfig, options: OpenSessionOptions) {
	const { modelRuntime: models, settingsManager: settings } = services;
	const { model, thinking, warning } = selection;
	const performance = createAssistantPerformanceTracker();
	const cache = new CacheWarmer(models.stream, manager, () => settings.getCacheWarmingMode());
	const budgets = settings.getThinkingBudgets();
	const agent: Agent = createSessionAgent(manager, model, thinking, () => settings.getBlockImages(), {
		steeringMode: settings.getSteeringMode(), followUpMode: settings.getFollowUpMode(), transport: settings.getTransport(),
		...(budgets && { thinkingBudgets: budgets }), maxRetryDelayMs: settings.getProviderRetrySettings().maxRetryDelayMs,
		...(options.remote && { transformContext: async messages => remoteRequestMessages(messages) }),
		onPayload: payload => speedPayload(payload, agent.state.model.provider, manager.getBranch()) ?? payload,
		streamFn(model, context, options) {
			const retry = settings.getProviderRetrySettings();
			const timeout = settings.getHttpIdleTimeoutMs();
			const maxRetries = options?.maxRetries ?? retry.maxRetries;
			const wsTimeout = options?.websocketConnectTimeoutMs ?? settings.getWebSocketConnectTimeoutMs();
			const request: ModelsSimpleStreamOptions = {
				...options, timeoutMs: options?.timeoutMs ?? retry.timeoutMs ?? (timeout === 0 ? 2147483647 : timeout),
				...(wsTimeout !== undefined && { websocketConnectTimeoutMs: wsTimeout }),
				...(maxRetries !== undefined && { maxRetries }), maxRetryDelayMs: options?.maxRetryDelayMs ?? retry.maxRetryDelayMs,
				identity: { userAgent: "detailed", version: PI_BASELINE_VERSION, attribution: PI_ATTRIBUTION },
				transformHeaders: headers => { performance.startRequest(); return headers; },
			};
			return cache.stream(agent, model, context, request);
		},
	});
	const session = new WorkspaceSession({ agent, tools: { workspace, telemetry, presentation: options.presentation, events: services.events }, cwd: services.cwd, resources: services.resources, presentation: options.sessionPresentation, reloadResources: services.reloadResources, discoverResources: services.discoverResources,
		settingsManager: settings, modelRuntime: models, modelConfig, sessionManager: manager, cacheWarmer: cache, performance, title: { ...options.title, signal: options.signal }, mcp: options.mcp, workspaceMcp: workspace.mcp,
		initialActiveToolNames: settings.getDefaultTools() ?? DEFAULT_TOOL_NAMES, sessionStartEvent: options.event }, workspace.prompt);

	return { session, warning };
}
