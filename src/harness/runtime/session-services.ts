import { WorkspaceModels } from "../models/workspace-models.ts";
import type { SessionModelConfig } from "../models/config/session-config.ts";
import { createSessionEvents } from "../session/events.ts";
import type { HarnessWorkspace } from "../session/workspace.ts";
import { userPromptPaths } from "../context/templates/discovery.ts";
import type { WorkspaceResources } from "../context/resources/catalog.ts";
import type { WorkspaceSettings } from "../session/settings/workspace.ts";

export type WorkspaceServices = Awaited<ReturnType<typeof loadWorkspaceServices>>;

export async function loadWorkspaceServices(cwd: string, agentDir: string, modelConfig: SessionModelConfig, settingsManager: WorkspaceSettings, signal: AbortSignal, local: boolean, workspace: Pick<HarnessWorkspace, "discoverProjectResources">, resources: WorkspaceResources) {
	const modelRuntime = new WorkspaceModels(agentDir, modelConfig);
	signal.throwIfAborted();
	const discoverResources = async () => {
		for (const path of userPromptPaths()) resources.extend("prompts", path, "user");
		if (settingsManager.isProjectTrusted()) await workspace.discoverProjectResources(cwd, resources);
		return [...resources.diagnostics.map(item => `${item.path}: ${item.message}`), ...resources.conflictWarnings()];
	};
	const events = createSessionEvents();
	const reloadResources = async () => {
		resources.load(cwd, agentDir, settingsManager, local);
		modelRuntime.configureProviders();
	};
	await reloadResources();
	signal.throwIfAborted();
	const diagnostics: { type: "warning" | "error"; message: string }[] = [];
	await modelRuntime.refresh({ allowNetwork: false, signal });
	signal.throwIfAborted();
	const error = modelRuntime.getError();
	if (error) diagnostics.push({ type: "warning", message: `models.json error: ${error}` });
	return { events, cwd, modelRuntime, settingsManager, resources, reloadResources, discoverResources, diagnostics };
}
