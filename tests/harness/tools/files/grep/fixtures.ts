import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect } from "vitest";

import { clearGrepTestRuntime as clearGrepIndex } from "../../../../helpers/grep-tool.ts";
import type { GrepSuccess } from "../../../../../src/harness/tools/files/grep/types.ts";
import { isFailed, type ToolOutcome } from "../../../../../src/harness/tools/files/shared/result.ts";
import { useTestConfigs, useTempDir } from "../../../../helpers/lifecycle.ts";

export interface GrepTestContext {
	readonly workspace: string;
	readonly outside: string;
	readonly configPath: string;
	useConfig(limits: Record<string, number>): Promise<void>;
}

export function createGrepTestContext(configFile = useTestConfigs()): GrepTestContext {
	const workspaceTemp = useTempDir("o-pi-grep-");
	const outsideTemp = useTempDir("o-pi-grep-outside-");

	beforeEach(async () => {
		const configPath = configFile("file-tools");
		await writeConfig(configPath);
		clearGrepIndex();
	});

	afterEach(() => {
		clearGrepIndex();
	});

	return {
		get workspace() { return workspaceTemp.path; },
		get outside() { return outsideTemp.path; },
		get configPath() { return configFile("file-tools"); },
		async useConfig(limits) {
			const configPath = configFile("file-tools");
			await writeConfig(configPath, limits);
		},
	};
}

export async function writeConfig(configPath: string, limits: Record<string, number> = {}): Promise<void> {
	await writeFile(
		configPath,
		JSON.stringify(
			{
				blocked_path: [".git/"],
				ignored_path: [],
				ignore: { builtin_profile: "none", gitignore: false },
				limits: {
					grep_result_limit: 8,
					grep_related_result_limit: 8,
					grep_regional_display_limit: 3,
					grep_max_depth: 12,
					grep_ast_max_file_bytes: 4096,
					...limits,
				},
			},
			null,
			2,
		),
	);
}

export function expectGrepSuccess(result: ToolOutcome<GrepSuccess>): GrepSuccess {
	if (isFailed(result)) throw new Error(`${result.error.code}: ${result.error.message}`);
	return result;
}

export function firstRegion(result: GrepSuccess) {
	const region = result.regions[0];
	if (region === undefined) throw new Error("missing region");
	return region;
}

export async function assertStrictMatches(workspace: string, result: GrepSuccess, query: string): Promise<void> {
	for (const region of result.regions) {
		const text = await readFile(path.join(workspace, region.path), "utf8");
		const lines = text.split(/\n/u);
		expect(region.match_lines?.length).toBeGreaterThan(0);
		for (const lineNumber of region.match_lines ?? []) {
			const line = lines[lineNumber - 1] ?? "";
			expect(result.query_mode === "literal" ? line.includes(query) : new RegExp(query, "u").test(line)).toBe(true);
		}
	}
}
