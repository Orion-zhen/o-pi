import { beforeEach } from "vitest";
import type { GrepParams, GrepSuccess } from "../../../../../src/harness/tools/files/grep/types.ts";
import type { LspFileOperations } from "../../../../../src/harness/workspace/lsp/file-operations.ts";
import { expectSuccess } from "../result-fixtures.ts";
import { useFileWorkspace } from "../workspace-fixtures.ts";

const defaultLimits = {
	grep_result_limit: 8,
	grep_related_result_limit: 8,
	grep_regional_display_limit: 3,
	grep_max_depth: 12,
	grep_ast_max_file_bytes: 4096,
};

export function createGrepTestContext(lsp?: LspFileOperations) {
	const { file, external, seed, configFile, search, useConfig: saveConfig } = useFileWorkspace("grep", lsp);
	const useConfig = (overrides: Record<string, number> = {}, blocked_path = [".git/"]) => saveConfig({
		blocked_path, ignored_path: [], ignore: { builtin_profile: "none", gitignore: false },
		limits: { ...defaultLimits, ...overrides },
	});
	beforeEach(() => useConfig());
	const grep = async (query: string, options: Omit<GrepParams, "query"> = {}) =>
		expectSuccess(await search({ query, ...options }));

	return { file, external, seed, configFile, saveConfig, useConfig, search, grep };
}

export function firstRegion(result: GrepSuccess) {
	const region = result.regions[0];
	if (region === undefined) throw new Error("missing region");
	return region;
}
