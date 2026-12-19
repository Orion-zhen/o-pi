import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SessionEntry } from "../../../../src/harness/session/history/types.ts";
import { beforeEach } from "vitest";
import { SKILL_CONTEXT_ENTRY } from "../../../../src/harness/context/skills/types.ts";
import { localSession } from "../../../../src/harness/runtime/workspace-bindings/local.ts";
import { bindShellTools } from "../../../../src/harness/tools/shell/register.ts";
import type { ShellName } from "../../../../src/harness/tools/shell/runtime/platform.ts";
import { captureTools } from "../../../helpers/tools.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";
import { localShell } from "../../../../src/harness/tools/shell/local.ts";
import { loadShellToolsConfig, type ShellLimits } from "../../../../src/harness/tools/shell/runtime/config.ts";
import type { ExecuteShellRuntime, ShellToolDetails } from "../../../../src/harness/tools/shell/types.ts";

export function useShellWorkspace(prefix: string) {
	const temp = useTempDir(prefix);
	preserveEnv("TMPDIR", "TMP", "TEMP", "PI_CODING_AGENT_DIR");
	beforeEach(async () => {
		process.env.TMPDIR = process.env.TMP = process.env.TEMP = temp.path;
		process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
		await mkdir(path.join(temp.path, "agent", "configs"), { recursive: true });
	});
	return {
		get path() { return temp.path; },
		context(id: string, branch: readonly SessionEntry[] = [], file = path.join(temp.path, "session.jsonl")) {
			return {
				cwd: temp.path,
				sessionManager: { getSessionId: () => id, getSessionFile: () => file, getBranch: () => branch },
			};
		},
		configure(settings: Record<string, unknown>) {
			return writeFile(path.join(temp.path, "agent/configs/shell-tools.jsonc"), JSON.stringify(settings));
		},
	};
}

export function registeredShellTools(shell = localSession({ sharedLsp: true }).openTools().shell) {
	const { registered, register } = captureTools();
	bindShellTools(register, shell);
	return registered;
}

export function registeredShellTool(name: ShellName, registered = registeredShellTools()) {
	const tool = registered.find((tool) => tool.name === name);
	if (!tool) throw new Error(`未注册 ${name}`);
	return tool;
}

export function loadedSkill(root: string): SessionEntry[] {
	return [{ type: "custom", id: "load", parentId: null, timestamp: "t", customType: SKILL_CONTEXT_ENTRY,
		data: { name: "demo", path: path.join(root, "SKILL.md"), root, contentHash: "hash", scope: "project", loadedBy: "manual" } }];
}

export function outputLog({ full_output_path }: Pick<ShellToolDetails, "full_output_path">) {
	if (!full_output_path) throw new Error("缺少日志");
	return full_output_path;
}

export async function runBash(cwd: string, command: string, options: Pick<ExecuteShellRuntime, "signal" | "onUpdate"> & {
	timeout?: number; limits?: Partial<ShellLimits>;
} = {}) {
	const config = await loadShellToolsConfig();
	const { timeout = config.default_timeout_seconds, limits, ...runtime } = options;
	const call = await localShell.prepare({ shell: "bash", command, source: command, cwd, timeout, signal: runtime.signal,
		config: { ...config, limits: { ...config.limits, ...limits } }, session: { sessionId: "session", reasoningLevel: "off" },
		hostSessionFile: path.join(cwd, "session.jsonl") });
	return call.run({ toolCallId: "capture", ...runtime });
}
