import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { beforeEach } from "vitest";
import { preserveEnv, setTestHome, useTempDir } from "../helpers/lifecycle.ts";

export const directions = [
	{ first: "Pi", second: "opi" }, { first: "opi", second: "Pi" },
] as const;

export function usePiWorkspace() {
	const temp = useTempDir("opi-pi-compat-");
	const workspace = {
		get agentDir() { return join(temp.path, ".pi", "agent"); },
		get cwd() { return join(temp.path, "workspace"); },
	};
	preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "PI_SUBAGENT_CHILD");
	beforeEach(async () => {
		setTestHome(temp.path);
		process.env.PI_CODING_AGENT_DIR = workspace.agentDir;
		process.env.PI_OFFLINE = "1";
		delete process.env.PI_SUBAGENT_CHILD;
		await mkdir(workspace.agentDir, { recursive: true });
		await mkdir(workspace.cwd);
	});
	return workspace;
}
