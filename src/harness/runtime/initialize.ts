import { resolve } from "node:path";
import { ENV_AGENT_DIR, normalizePath } from "../session/paths.ts";

export async function initializeApplication(agentDir?: string) {
	if (agentDir) process.env[ENV_AGENT_DIR] = resolve(normalizePath(agentDir));
	await import("./environment.ts");
}
