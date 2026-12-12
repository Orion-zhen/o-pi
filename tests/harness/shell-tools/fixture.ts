import { mkdir } from "node:fs/promises";
import path from "node:path";
import { createLocalBashOperations } from "../../../src/harness/shell-tools/runtime/local-operations.ts";
import type { SessionEntry } from "../../../src/harness/session/types.ts";
import { beforeEach } from "vitest";
import { SKILL_CONTEXT_ENTRY } from "../../../src/harness/skill-context/types.ts";
import { localSession } from "../../../src/harness/bindings/session.ts";
import { bindShellTools } from "../../../src/harness/bindings/shell-tools.ts";
import type { ShellName } from "../../../src/harness/shell-tools/runtime/platform.ts";
import { captureTools } from "../../helpers/tools.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";
import { runCapturedShell } from "../../../src/harness/shell-tools/captured-command.ts";
import { loadShellToolsConfig, type ShellLimits } from "../../../src/harness/shell-tools/runtime/config.ts";
import type { ExecuteShellRuntime } from "../../../src/harness/shell-tools/types.ts";

export function useShellWorkspace(prefix: string) {
	const temp = useTempDir(prefix);
	preserveEnv("TMPDIR", "TMP", "TEMP", "PI_CODING_AGENT_DIR");
	beforeEach(async () => {
		process.env.TMPDIR = process.env.TMP = process.env.TEMP = temp.path;
		process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
		await mkdir(path.join(temp.path, "agent", "configs"), { recursive: true });
	});
	return temp;
}

export function registeredShellTool(name: ShellName) {
	const { registered, add } = captureTools();
	bindShellTools(add, localSession().openTools(process.cwd()).shell);
	const tool = registered.find((tool) => tool.name === name);
	if (!tool) throw new Error(`未注册 ${name}`);
	return tool;
}

export function loadedSkill(root: string): SessionEntry[] {
	return [{ type: "custom", id: "load", parentId: null, timestamp: "t", customType: SKILL_CONTEXT_ENTRY,
		data: { name: "demo", path: path.join(root, "SKILL.md"), root, contentHash: "hash", scope: "project", loadedBy: "manual" } }];
}

export async function runBash(cwd: string, command: string, options: Pick<ExecuteShellRuntime, "signal" | "onUpdate"> & {
	timeout?: number; limits?: Partial<ShellLimits>;
} = {}) {
	const config = await loadShellToolsConfig();
	return runCapturedShell({ command, cwd, env: process.env, timeout: options.timeout ?? config.default_timeout_seconds,
		limits: { ...config.limits, ...options.limits }, operations: createLocalBashOperations(),
	}, { sessionId: "session", toolCallId: "capture" }, options.signal, options.onUpdate);
}
