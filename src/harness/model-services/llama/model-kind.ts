import type { LlamaModelInfo } from "./client.ts";

export type LlamaModelKind =
	| { type: "preset" }
	| { type: "models-dir" }
	| { type: "cache" }
	| { type: "preset-repo"; preset: string }
	| { type: "preset-draft"; preset: string }
	| { type: "unknown" };

export interface LlamaCatalogEntry {
	model: LlamaModelInfo;
	kind: LlamaModelKind;
}

export function classifyLlamaModels(catalog: readonly LlamaModelInfo[]): LlamaCatalogEntry[] {
	const repos = presetRepos(catalog, "--hf-repo");
	const drafts = presetRepos(catalog, "--hf-repo-draft");
	return catalog.map((model) => ({ model, kind: kindOf(model, repos, drafts) }));
}

interface PresetRepo {
	preset: string;
	repo: string;
}

function presetRepos(catalog: readonly LlamaModelInfo[], flag: string): PresetRepo[] {
	const repos: PresetRepo[] = [];
	for (const model of catalog) {
		if (model.source !== "preset") continue;
		const args = model.status.args ?? [];
		for (let index = 0; index < args.length - 1; index++) {
			const repo = args[index + 1];
			if (repo !== undefined && args[index] === flag) repos.push({ preset: model.id, repo: repo.toLowerCase() });
		}
	}
	return repos;
}

function kindOf(model: LlamaModelInfo, repos: PresetRepo[], drafts: PresetRepo[]): LlamaModelKind {
	switch (model.source) {
		case "preset":
			return { type: "preset" };
		case "models_dir":
			return { type: "models-dir" };
		case "cache": {
			const repo = repos.find((entry) => cacheEntryOf(model.id, entry.repo));
			if (repo) return { type: "preset-repo", preset: repo.preset };
			const draft = drafts.find((entry) => cacheEntryOf(model.id, entry.repo));
			return draft ? { type: "preset-draft", preset: draft.preset } : { type: "cache" };
		}
		default:
			return { type: "unknown" };
	}
}


function cacheEntryOf(id: string, repo: string): boolean {
	const lower = id.toLowerCase();
	return repo.includes(":") ? lower === repo : lower.startsWith(`${repo}:`);
}

export function llamaModelRank(kind: LlamaModelKind): number {
	switch (kind.type) {
		case "preset":
		case "models-dir":
		case "unknown":
			return 0;
		case "cache":
			return 1;
		case "preset-repo":
			return 2;
		case "preset-draft":
			return 3;
	}
}

export function llamaModelLabel(kind: LlamaModelKind): string | undefined {
	switch (kind.type) {
		case "preset":
			return "preset";
		case "models-dir":
			return "models-dir";
		case "cache":
			return "hf cache";
		case "preset-repo":
			return `hf cache · same repo as ${kind.preset}`;
		case "preset-draft":
			return `hf cache · draft for ${kind.preset}`;
		case "unknown":
			return undefined;
	}
}

export function compareLlamaEntries(left: LlamaCatalogEntry, right: LlamaCatalogEntry): number {
	return (
		Number(llamaModelIsLoaded(right.model)) - Number(llamaModelIsLoaded(left.model)) ||
		llamaModelRank(left.kind) - llamaModelRank(right.kind) ||
		left.model.id.localeCompare(right.model.id)
	);
}

export function llamaModelIsLoaded(model: LlamaModelInfo): boolean {
	return model.status.value === "loaded" || model.status.value === "sleeping";
}
