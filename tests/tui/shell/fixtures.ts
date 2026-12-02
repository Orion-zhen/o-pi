import os from "node:os";
import path from "node:path";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../src/harness/config/loader.ts";
import type { TuiConfig, TuiHomeSnapshot } from "../../../src/tui/types.ts";

export function defaultTuiConfig(): TuiConfig {
	return readDefaultJsoncConfigSync<TuiConfig>(CONFIG_DEFINITIONS.tui);
}

export function tuiSnapshot(overrides: Partial<TuiHomeSnapshot> = {}): TuiHomeSnapshot {
	return {
		cwd: "/repo", sessionName: undefined,
		model: undefined, routedModel: undefined, responseModel: undefined,
		context: undefined, skills: undefined,
		status: "ready",
		thinkingLevel: "off",
		codexSpeed: null,
		availableProviderCount: 0,
		tools: { activeNames: [], allNames: [] },
		...overrides,
	};
}

export function homeSnapshot(context: TuiHomeSnapshot["context"] = { tokens: 74_000, contextWindow: 200_000, percent: 37 }): TuiHomeSnapshot {
	const toolNames = ["ls", "read", "write", "edit", "find", "grep", "bash", "websearch", "webfetch", "subagent", "skill"];
	return tuiSnapshot({
		cwd: path.join(os.homedir(), "pi-dev"),
		git: "main",
		model: { id: "deepseek-v4-flash-free", provider: "opencode", reasoning: true },
		thinkingLevel: "high",
		availableProviderCount: 2,
		context,
		tools: { activeNames: toolNames, allNames: toolNames },
		skills: { totalCount: 3, modelInvocableCount: 1 },
	});
}

export function plainTheme() {
	return { fg: (_color: string, text: string) => text };
}
