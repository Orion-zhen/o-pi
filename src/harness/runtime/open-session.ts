import { Agent } from "@earendil-works/pi-agent-core";
import { convertToLlm } from "../context/convert.ts";
import { WorkspaceResources } from "../context/resources/catalog.ts";
import { speedPayload } from "../models/codex-speed/state.ts";
import type { ModelsConfig } from "../models/config/schema.ts";
import { CacheWarmer } from "../models/requests/cache-warmer.ts";
import { modelRequestOptions } from "../models/requests/options.ts";
import { resolveModelScope } from "../models/selection/scope.ts";
import { selectSessionModel } from "../models/selection/session.ts";
import { WorkspaceModels } from "../models/workspace-models.ts";
import { TelemetryService } from "../observability/telemetry/service.ts";
import { getAgentDir } from "../platform/storage/agent-paths.ts";
import type { SessionStartReason } from "../session/events.ts";
import { isRemoteHistoryDir } from "../session/history/location.ts";
import type { SessionManager } from "../session/history/manager.ts";
import type { SessionHost } from "../session/options.ts";
import { WorkspaceSettings } from "../session/settings/workspace.ts";
import type { McpPresentation } from "../session/tools/mcp.ts";
import { WorkspaceSession } from "../session/workspace-session.ts";
import { bindWorkspaceExecution } from "../session/tools/execution.ts";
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
		? createRemoteSession(remote, child?.profile)
		: localSession({ sharedLsp: host.kind === "interactive", profile: child?.profile });
	const projectTrust = new ProjectTrust(options.trust, (title, choices) => host.ui.select(title, choices, { signal }), signal, remote);
	const settings = await WorkspaceSettings.open(cwd, projectTrust, signal);
	const models = new WorkspaceModels(agentDir, (config, error) => {
		cache.onCatalogChanged();
		options.onModels(config, error);
	});
	const cache = new CacheWarmer(models.stream, manager, () => settings.session.global.cache_warming);
	await models.reload(signal);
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
	if (settings.notices.models) {
		diagnostics.push(...favorites.diagnostics.map(item => item.message));
		if (warning) diagnostics.push(warning);
	}

	const telemetry = new TelemetryService(workspace.gitRevision);
	const agent = new Agent({
		sessionId: manager.getSessionId(),
		initialState: { ...(model && { model }), thinkingLevel: thinking, messages: context.messages },
		convertToLlm: messages => convertToLlm(messages, { blockImages: settings.session.value.images.block_images, remote: !!remote }),
		steeringMode: settings.session.value.steering_mode, followUpMode: settings.session.value.follow_up_mode,
		onPayload: (payload, model) => speedPayload(payload, model.provider, manager.getBranch()),
		streamFn(model, context, options) {
			return cache.stream(session, model, context, { ...options, ...modelRequestOptions(settings.model.value) });
		},
	});
	if (model && !context.model) manager.appendModelChange(model.provider, model.id);
	if (context.thinkingLevel === undefined) manager.appendThinkingLevelChange(thinking);
	const resources = new WorkspaceResources();
	const config = {
		sessionManager: manager, modelRuntime: models, settingsManager: settings, resources,
		agent, workspace, telemetry, cacheWarmer: cache, host, signal, mcp: { ...options.mcp, ui: host.ui },
	};
	const session = new WorkspaceSession(config);

	async function start(reason: SessionStartReason, previousTools?: string[]) {
		const modelError = models.getError();
		if (modelError) host.ui.notify(`models.json error: ${modelError}`, "warning");
		await session.selection.initialize(previousTools);
		await session.mcp.start();
		await session.tools.start(reason);
		await session.bindings.start();
		session.thinkingPreferences.restore(manager.getBranch());
		resources.load(cwd, agentDir, settings, !remote);
		if (settings.isProjectTrusted()) await workspace.discoverProjectResources(cwd, resources);
		const warnings = settings.notices.resources
			? [...resources.diagnostics.map(item => `${item.path}: ${item.message}`), ...resources.conflictWarnings()] : [];
		if (host.kind === "interactive") host.resourceWarnings(warnings);
		else for (const warning of warnings) host.ui.notify(warning, "warning");
		try { await session.title?.start(); } catch (error) { host.ui.notify(`Auto-title: ${error}`, "warning"); }
	}

	async function close(reason: "reload" | "quit") {
		session.title?.close();
		await session.mcp.close();
		try { await session.bindings.close(reason); } finally { await session.tools.close(reason); }
	}

	async function reload(signal: AbortSignal) {
		const trusted = await projectTrust.known(cwd) ?? await projectTrust.decide(cwd, settings.resources.global.default_project_trust);
		signal.throwIfAborted();
		await session.loadout.nestedToolCalls.settle();
		const previousTools = session.selection.namesForReload();
		settings.reload(trusted);
		await close("reload");
		session.applyPreferences();
		const { errors } = await models.reload(signal);
		if (errors.size && settings.notices.models) host.ui.notify(`重载时有 ${errors.size} 个服务未能刷新模型目录。`, "warning");
		const scopes = resolveScopes();
		if (session.model) {
			session.setThinkingLevel(session.thinkingLevel);
		} else {
			const { model, warning } = selectSessionModel(manager.buildSessionProjection(), settings.model.value, models, scopes.scope.scopedModels[0]);
			if (model) await session.setModel(model);
			if (warning && settings.notices.models) host.ui.notify(warning, "warning");
		}
		session.tools = bindWorkspaceExecution(session, config);
		await start("reload", previousTools);
		return scopes;
	}

	async function dispose() {
		const credentials = models.dispose();
		try {
			await session.abort();
			await close("quit");
		} finally {
			session.dispose();
			await credentials;
		}
	}

	return { workspace, session, telemetry, scope, defaultScope, resolveScopes, diagnostics, start, reload, dispose };
}
