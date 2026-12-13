import { Agent } from "@earendil-works/pi-agent-core";
import type { ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { convertToLlm } from "../context/convert.ts";
import { WorkspaceResources } from "../context/resources/catalog.ts";
import { speedPayload } from "../models/codex-speed/state.ts";
import type { ModelsConfig } from "../models/config/schema.ts";
import { SessionModelConfig } from "../models/config/session-config.ts";
import { CacheWarmer } from "../models/requests/cache-warmer.ts";
import { modelRequestOptions } from "../models/requests/options.ts";
import { resolveModelScope } from "../models/selection/scope.ts";
import { selectSessionModel } from "../models/selection/session.ts";
import { WorkspaceModels } from "../models/workspace-models.ts";
import { createAssistantPerformanceTracker } from "../observability/message-performance/tracker.ts";
import { TelemetryService } from "../observability/telemetry/service.ts";
import { getAgentDir } from "../platform/storage/agent-paths.ts";
import type { SessionStartEvent } from "../session/events.ts";
import { isRemoteHistoryDir } from "../session/history/location.ts";
import type { SessionManager } from "../session/history/manager.ts";
import type { SessionHost } from "../session/options.ts";
import { WorkspaceSettings } from "../session/settings/workspace.ts";
import type { McpPresentation } from "../session/tools/mcp.ts";
import { WorkspaceSession } from "../session/workspace-session.ts";
import { initialToolNames } from "../tools/defaults/config.ts";
import type { RemoteWorkspace } from "../workspace/remote/workspace.ts";
import { ProjectTrust } from "../workspace/trust/project.ts";
import { localSession } from "./workspace-bindings/local.ts";
import { createRemoteSession } from "./workspace-bindings/remote/session.ts";

export type WorkspaceRuntime = Awaited<ReturnType<typeof openWorkspaceSession>>;

interface OpenSessionOptions {
	host: SessionHost;
	mcp: Omit<McpPresentation, "ui">;
	trust: Map<string, boolean>;
	remote: RemoteWorkspace | undefined;
	signal: AbortSignal;
	event: SessionStartEvent;
	cachedScope: string[] | undefined;
	onModels(config: ModelsConfig | undefined, error?: string): void;
}

/** 界面先挂载信任交互，再打开工作区。每次恢复或重建只创建一个 Agent。 */
export async function openWorkspaceSession(manager: SessionManager, options: OpenSessionOptions) {
	const { remote, signal, cachedScope, host } = options;
	const child = host.kind === "subagent" ? host : undefined;
	signal.throwIfAborted();
	const cwd = manager.getCwd();
	const agentDir = getAgentDir();
	const remoteHistory = isRemoteHistoryDir(manager.getSessionDir());
	if (remoteHistory !== !!remote) throw new Error("会话与工作区执行端不匹配。");
	const workspace = remote
		? createRemoteSession(remote, cwd, child?.profilePrompt)
		: localSession({ sharedLsp: host.kind === "interactive", profile: child?.profilePrompt });
	const projectTrust = new ProjectTrust(options.trust, (title, choices) => host.ui.select(title, choices, { signal }), signal, remote);
	const settings = await WorkspaceSettings.open(cwd, projectTrust, signal);
	const modelConfig = new SessionModelConfig(options.onModels);
	await modelConfig.reload();
	signal.throwIfAborted();

	const resources = new WorkspaceResources();
	const loadResources = () => resources.load(cwd, agentDir, settings, !remote);
	const models = new WorkspaceModels(agentDir, modelConfig);
	loadResources();
	models.configureProviders();
	await models.refresh({ allowNetwork: false, signal });
	signal.throwIfAborted();

	function resolveScopes() {
		const { global, project } = settings.model;
		const available = models.getAvailableSnapshot();
		const defaultScope = resolveModelScope(global.enabled_models, available);
		const scope = project.enabled_models ? resolveModelScope(project.enabled_models, available) : defaultScope;
		return { scope, defaultScope };
	}
	const { scope, defaultScope } = resolveScopes();
	const favorites = cachedScope ? resolveModelScope(cachedScope, models.getAvailableSnapshot()) : scope;
	const context = manager.buildSessionProjection();
	const { model, thinking, warning } = selectSessionModel(context, settings.model.value, models, favorites.scopedModels[0], child?.selection);
	const diagnostics: string[] = [];
	const error = models.getError();
	if (error) diagnostics.push(`models.json error: ${error}`);
	if (settings.notices.models) {
		diagnostics.push(...favorites.diagnostics.map(item => item.message));
		if (warning) diagnostics.push(warning);
	}

	const telemetry = new TelemetryService(workspace.gitRevision);
	const performance = createAssistantPerformanceTracker();
	const cache = new CacheWarmer(models.stream, manager, () => settings.session.global.cache_warming);
	const agent = new Agent({
		sessionId: manager.getSessionId(),
		initialState: { ...(model && { model }), thinkingLevel: thinking, messages: context.messages },
		convertToLlm: messages => convertToLlm(messages, { blockImages: settings.session.value.images.block_images, remote: !!remote }),
		steeringMode: settings.session.value.steering_mode, followUpMode: settings.session.value.follow_up_mode,
		onPayload: payload => speedPayload(payload, agent.state.model.provider, manager.getBranch()) ?? payload,
		streamFn(model, context, options) {
			const request: ModelsSimpleStreamOptions = {
				...modelRequestOptions(settings.model.value, options),
				transformHeaders: headers => { performance.startRequest(); return headers; },
			};
			return cache.stream(agent, model, context, request);
		},
	});
	if (model && !context.model) manager.appendModelChange(model.provider, model.id);
	if (context.thinkingLevel === undefined) manager.appendThinkingLevelChange(thinking);
	const session = new WorkspaceSession({
		sessionManager: manager, modelRuntime: models, settingsManager: settings, resources, loadResources,
		agent, workspace, telemetry, modelConfig, cacheWarmer: cache, performance,
		host, signal, mcp: { ...options.mcp, ui: host.ui }, sessionStartEvent: options.event,
		initialActiveToolNames: initialToolNames(settings.tools, workspace.site.platform, !!remote),
	});
	session.recovery.trackProjection(context);

	async function reload(signal: AbortSignal) {
		const trusted = await projectTrust.known(cwd) ?? await projectTrust.decide(cwd, settings.resources.global.default_project_trust);
		signal.throwIfAborted();
		await session.reload(signal, trusted);
		return resolveScopes();
	}

	async function dispose() {
		try {
			await session.abort();
			await session.mcp.close();
			await session.bindings.close("quit");
		} finally {
			session.dispose();
			await models.settleCredentialWrites();
		}
	}

	return { workspace, session, telemetry, scope, defaultScope, resolveScopes, diagnostics, reload, dispose };
}
