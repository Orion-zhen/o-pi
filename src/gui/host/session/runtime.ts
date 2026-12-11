import type { SessionManager } from "../../../harness/session/manager.ts";
import { getAgentDir } from "../../../harness/session/paths.ts";
import { sdkManager } from "../../../harness/runtime/sdk-session-store.ts";
import { EventEmitter } from "node:events";
import { clampThinkingLevel, getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { MODEL_THINKING_LEVELS } from "@earendil-works/pi-ai/providers/model-schema";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
	createAgentSessionServices,
	createAgentSessionFromServices,
	AgentSessionRuntime,
	SettingsManager,
	resolveModelScopeWithDiagnostics,
	type AgentSession,
	type AgentSessionRuntimeDiagnostic,
	type SessionStartEvent,
	type CreateAgentSessionRuntimeFactory,
} from "@earendil-works/pi-coding-agent";
import type { GuiProjectTrust } from "./project-trust.ts";
import { createGuiExtensions, type GuiExtensionBindings } from "./extensions.ts";
import type { GuiModelScope } from "./models.ts";
import type { GuiModel } from "../../shared/protocol/state.ts";

EventEmitter.defaultMaxListeners = 20;

export async function createGuiRuntime(
	cwd: string,
	bindings: GuiExtensionBindings & { projectTrust: GuiProjectTrust; noContextFiles?: boolean },
	sessionManager: SessionManager,
	initialEvent: SessionStartEvent,
	cachedScope: string[] | undefined,
	modelScope: GuiModelScope,
) {
	const { dialogs, projectTrust } = bindings;
	const agentDir = getAgentDir();
	const factory: CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
		const diagnostics: AgentSessionRuntimeDiagnostic[] = [];
		const known = await projectTrust.known(cwd);
		const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: known ?? false });
		const services = await createAgentSessionServices({
			cwd,
			agentDir,
			settingsManager,
			resourceLoaderOptions: { extensionFactories: createGuiExtensions(bindings), noContextFiles: !!bindings.noContextFiles },
			...(known === undefined && { resourceLoaderReloadOptions: {
				resolveProjectTrust: ({ extensionsResult }) => projectTrust.decide(cwd, settingsManager.getDefaultProjectTrust(), extensionsResult,
					message => diagnostics.push({ type: "warning", message })),
			} }),
		});
		const defaultPatterns = settingsManager.getGlobalSettings().enabledModels ?? [];
		const patterns = cachedScope ?? settingsManager.getEnabledModels() ?? [];
		const defaultScope = await resolveModelScopeWithDiagnostics(defaultPatterns, services.modelRuntime);
		const scope = patterns.length === defaultPatterns.length && patterns.every((pattern, index) => pattern === defaultPatterns[index])
			? defaultScope : await resolveModelScopeWithDiagnostics(patterns, services.modelRuntime);
		modelScope.initialize(scope, defaultScope);
		const context = sessionManager.buildSessionContext();
		const model = context.messages.length === 0 && context.model
			? services.modelRuntime.getModel(context.model.provider, context.model.modelId)
			: undefined;
		const initialSelection = model ? { model, thinkingLevel: context.thinkingLevel as ThinkingLevel } : {};
		const result = await createAgentSessionFromServices({
			services,
			sessionManager,
			...initialSelection,
			...(sessionStartEvent ? { sessionStartEvent } : {}),
			scopedModels: scope.scopedModels,
		});
		diagnostics.push(...services.diagnostics, ...scope.diagnostics);
		for (const { path, error } of services.resourceLoader.getExtensions().errors)
			diagnostics.push({ type: "error", message: `${path}: ${error}` });
		if (result.session.model && result.modelFallbackMessage)
			diagnostics.push({ type: "warning", message: result.modelFallbackMessage });
		return { ...result, services, diagnostics };
	};
	// GUI 允许打开失效工作区，目录检查留在消息提交边界，不使用 SDK 的启动目录校验。
	const result = await factory({ cwd, agentDir, sessionManager: sdkManager(sessionManager), sessionStartEvent: initialEvent });
	const runtime = new AgentSessionRuntime(result.session, result.services, factory, result.diagnostics, result.modelFallbackMessage);
	for (const { type, message } of runtime.takeUnreportedDiagnostics()) dialogs.notify(message, type);
	return runtime;
}

export function guiModel(model: NonNullable<AgentSession["model"]>): GuiModel {
	return {
		id: model.id, provider: model.provider, name: model.name, contextWindow: model.contextWindow,
		...(model.label !== undefined && { label: model.label }),
		...(model.rank !== undefined && { rank: model.rank }),
		thinking: {
			levels: getSupportedThinkingLevels(model),
			resolved: Object.fromEntries(MODEL_THINKING_LEVELS.map((level) => [level, clampThinkingLevel(model, level)])),
		},
	};
}
