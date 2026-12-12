import { mkdir } from "node:fs/promises";
import path from "node:path";
import { createLocalBashOperations } from "../../../../src/harness/tools/shell/runtime/local-operations.ts";
import type { SessionEntry } from "../../../../src/harness/session/history/types.ts";
import { beforeEach } from "vitest";
import { SKILL_CONTEXT_ENTRY } from "../../../../src/harness/context/skills/types.ts";
import { localSession } from "../../../../src/harness/runtime/workspace-bindings/local.ts";
import { bindShellTools } from "../../../../src/harness/tools/shell/register.ts";
import type { ShellName } from "../../../../src/harness/tools/shell/runtime/platform.ts";
import { captureTools } from "../../../helpers/tools.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";
import { runCapturedShell } from "../../../../src/harness/tools/shell/captured-command.ts";
import { loadShellToolsConfig, type ShellLimits } from "../../../../src/harness/tools/shell/runtime/config.ts";
import type { ExecuteShellRuntime } from "../../../../src/harness/tools/shell/types.ts";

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
	const { registered, register } = captureTools();
	bindShellTools(register, localSession({ sharedLsp: true }).openTools(process.cwd()).shell);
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
