import { join } from "node:path";
import { createLlamaProvider } from "../model-services/llama/provider.ts";
import { builtinSource } from "../tool-loadout/builtin-source.ts";
import { WorkspaceModels } from "../model-services/workspace-models.ts";
import type { SessionModelConfig } from "../model-services/session-config.ts";
import { createSessionEvents } from "./events.ts";
import type { HarnessWorkspace } from "../bindings/session.ts";
import { userPromptPaths } from "../prompt-resources/discovery.ts";
import type { WorkspaceResources } from "../project-resources/catalog.ts";
import type { WorkspaceSettings } from "./settings.ts";

export type WorkspaceServices = Awaited<ReturnType<typeof loadWorkspaceServices>>;

export async function loadWorkspaceServices(cwd: string, agentDir: string, modelConfig: SessionModelConfig, settingsManager: WorkspaceSettings, signal: AbortSignal, local: boolean, workspace: Pick<HarnessWorkspace, "templates" | "skillPaths">, resources: WorkspaceResources, options: import("./args.ts").Args | undefined = undefined) {
	const provider = options?.provider ?? (options?.model?.includes("/") ? options.model.split("/")[0] : settingsManager.getSettings().defaultProvider);
	const modelRuntime = new WorkspaceModels(agentDir, modelConfig, options?.apiKey && provider ? { provider, key: options.apiKey } : undefined);
	signal.throwIfAborted();
	const templates = workspace.templates();
	const discoverResources = async (warn: (message: string) => void) => {
		if (!options?.noPromptTemplates) for (const path of userPromptPaths()) resources.extend("prompts", path, "workspace");
		if (settingsManager.isProjectTrusted()) {
			if (!options?.noSkills) for (const path of await workspace.skillPaths(cwd, new Set(resources.skills.keys()), warn)) resources.extend("skills", path, "workspace");
			if (!options?.noPromptTemplates) for (const path of await templates.discover(cwd)) resources.extend("prompts", path, "workspace");
		}
		for (const item of resources.diagnostics) warn(`${item.path}: ${item.message}`);
	};
	const events = createSessionEvents();
	const reloadResources = async () => {
		await templates.dispose?.();
		resources.load(cwd, agentDir, settingsManager, local, [
			...(!options?.noSkills ? ["skills" as const] : []), ...(!options?.noPromptTemplates ? ["prompts" as const] : []),
		]);
		for (const file of options?.skills ?? []) resources.extend("skills", file, "cli");
		for (const file of options?.promptTemplates ?? []) resources.extend("prompts", file, "cli");
		const llama = builtinSource("llama.cpp", settingsManager.getGlobalSettings().extensions ?? [], settingsManager.getProjectSettings().extensions ?? [], agentDir, join(cwd, ".pi"));
		modelRuntime.setNativeProviders(llama ? [createLlamaProvider()] : []);
	};
	await reloadResources();
	signal.throwIfAborted();
	const diagnostics: { type: "warning" | "error"; message: string }[] = [];
	await modelRuntime.refresh({ allowNetwork: false, signal });
	signal.throwIfAborted();
	const error = modelRuntime.getError();
	if (error) diagnostics.push({ type: "warning", message: `models.json error: ${error}` });
	return { events, cwd, modelRuntime, settingsManager, resources, reloadResources, discoverResources, templates, diagnostics };
}
