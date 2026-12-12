import type { McpPresentation } from "./session/mcp.ts";
import type { TitlePresentation } from "../auto-title/session.ts";
import type { Agent } from "@earendil-works/pi-agent-core";
import { PI_ATTRIBUTION, type ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import type { SessionStartEvent } from "./session/types.ts";
import { resolveModelScope, type ScopedModel } from "../model-services/scope.ts";
import { WorkspaceSettings } from "./settings.ts";
import { loadWorkspaceServices, type WorkspaceServices } from "./session-services.ts";
import { CacheWarmer } from "./cache-warmer.ts";
import { WorkspaceSession } from "./session/workspace-session.ts";
import type { WorkspaceToolPresentation } from "./session/workspace-tools.ts";
import { PI_BASELINE_VERSION } from "../model-services/version.ts";
import { createAssistantPerformanceTracker } from "../message-performance/tracker.ts";
import { remoteRequestMessages } from "../remote-workspaces/bindings/request-messages.ts";
import { speedPayload } from "../codex-speed/state.ts";
import { SessionModelConfig } from "../model-services/session-config.ts";
import type { ModelsConfig } from "../model-services/schema.ts";
import { selectSessionModel } from "../model-services/selection.ts";
import type { SessionManager } from "../session/manager.ts";
import { DEFAULT_TOOL_NAMES } from "../tool-defaults/selection.ts";
import { createSessionAgent } from "./session-agent.ts";

import { ProjectTrust } from "./project-trust.ts";
import { getAgentDir } from "../session/paths.ts";
import { TelemetryService } from "../telemetry/service.ts";

import { localSession, type HarnessWorkspace } from "../bindings/session.ts";
import { createRemoteSession } from "../remote-workspaces/bindings/session.ts";
import type { RemoteWorkspace } from "../remote-workspaces/workspace.ts";
import { localSessionPrompt } from "../system-prompt/local.ts";
import { WorkspaceResources } from "../project-resources/catalog.ts";
import type { SessionPresentation } from "./session/bindings.ts";
import { isRemoteHistoryDir } from "./workspace.ts";

interface OpenSessionOptions {
	startup?: import("./args.ts").Args;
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
	selection?: import("../model-services/selection.ts").InitialSelection;
	onModels(config: ModelsConfig | undefined, error?: string): void;
}

/** 界面先挂载信任交互，再打开工作区。每次恢复或重建只创建一个 Agent。 */
export async function openWorkspaceSession(sessionManager: SessionManager, options: OpenSessionOptions) {
	const { remote, signal, cachedScope, startup } = options;
	signal.throwIfAborted();
	const cwd = sessionManager.getCwd();
	const agentDir = getAgentDir();
	const remoteHistory = isRemoteHistoryDir(sessionManager.getSessionDir() || cwd);
	if (remoteHistory !== !!remote) throw new Error("会话与工作区执行端不匹配。");
	const workspace = remote
		? createRemoteSession(remote, cwd, { contextFiles: !startup?.noContextFiles, skills: startup?.noSkills ? startup.skills?.length ? "explicit" : "off" : "discover", appendSystemPrompt: startup?.appendSystemPrompt?.join("\n\n"), profilePrompt: options.profilePrompt })
		: localSession({ sharedLsp: !!options.sessionPresentation && !startup, prompt: localSessionPrompt(options.profilePrompt, startup) });
	const projectTrust = new ProjectTrust(options.trust, options.selectTrust, signal, remote);
	const settingsManager = await WorkspaceSettings.open(cwd, projectTrust, signal);
	const resources = new WorkspaceResources();
	const telemetry = new TelemetryService(workspace.gitRevision);
	const modelConfig = new SessionModelConfig(options.onModels);
	await modelConfig.reload();
	signal.throwIfAborted();
	const services = await loadWorkspaceServices(cwd, agentDir, modelConfig, settingsManager, signal, !remoteHistory, workspace, resources, startup);
	function resolveScopes(selected?: string[]) {
		const defaults = settingsManager.getGlobalSettings().enabledModels ?? [];
		const patterns = selected ?? settingsManager.getEnabledModels() ?? [];
		const available = services.modelRuntime.getAvailableSnapshot();
		const defaultScope = resolveModelScope(defaults, available);
		const scope = patterns.length === defaults.length && patterns.every((pattern, index) => pattern === defaults[index])
			? defaultScope : resolveModelScope(patterns, available);
		return { scope, defaultScope };
	}
	const { scope, defaultScope } = resolveScopes(cachedScope);
	signal.throwIfAborted();

	const { session, warning } = bindWorkspaceSession(services, sessionManager, scope.scopedModels, workspace, telemetry, modelConfig, options);
	const diagnostics = [...services.diagnostics, ...scope.diagnostics,
		...(warning ? [{ type: "warning" as const, message: warning }] : []),
	];
	const systemPrompt = () => session.readSystemPrompt();
	return { cwd, workspace, session, services, telemetry, systemPrompt, scope, defaultScope, diagnostics, async reload(signal: AbortSignal, selected?: string[]) {
		const trusted = await projectTrust.known(cwd) ?? await projectTrust.decide(cwd, settingsManager.getDefaultProjectTrust());
		signal.throwIfAborted();
		settingsManager.setProjectTrusted(trusted);
		await session.reload(signal);
		const scopes = resolveScopes(selected);
		session.setScopedModels(scopes.scope.scopedModels);
		return scopes;
	}, async dispose() {
		try {
			await session.abort();
			await session.mcp.close();
			await session.bindings.close("quit");
		} finally {
			session.dispose();
			await Promise.all([services.templates.dispose?.(), services.modelRuntime.settleCredentialWrites(), settingsManager.flush()]);
		}
	} };
}

function bindWorkspaceSession(services: WorkspaceServices, manager: SessionManager, scopedModels: ScopedModel[], workspace: HarnessWorkspace,
	telemetry: TelemetryService, modelConfig: SessionModelConfig, options: OpenSessionOptions) {
	const { modelRuntime: models, settingsManager: settings } = services;
	const { model, thinking, warning } = selectSessionModel(manager, settings, models, options.selection);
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
	const session = new WorkspaceSession({ agent, tools: { workspace, telemetry, startup: options.startup, presentation: options.presentation, events: services.events }, cwd: services.cwd, resources: services.resources, presentation: options.sessionPresentation, reloadResources: services.reloadResources, discoverResources: services.discoverResources, scopedModels,
		settingsManager: settings, modelRuntime: models, modelConfig, sessionManager: manager, cacheWarmer: cache, performance, title: { ...options.title, signal: options.signal }, mcp: options.mcp, workspaceMcp: workspace.mcp, projectSkills: workspace.project,
		initialActiveToolNames: settings.getDefaultTools() ?? DEFAULT_TOOL_NAMES, sessionStartEvent: options.event }, workspace.prompt);

	return { session, warning };
}
