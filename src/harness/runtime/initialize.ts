import { resolve } from "node:path";
import { ENV_AGENT_DIR, normalizePath } from "../session/paths.ts";

export type AgentDirArg =
	| { kind: "ok"; args: string[]; agentDir: string | undefined }
	| { kind: "error"; message: string };

export async function initializeApplication(agentDir?: string) {
	if (agentDir) process.env[ENV_AGENT_DIR] = resolve(normalizePath(agentDir));
	await import("./environment.ts");
}

export function takeAgentDirArg(args: string[]): AgentDirArg {
	const rest: string[] = [];
	let agentDir: string | undefined;
	const remaining = args.values();
	for (const arg of remaining) {
		if (arg === "--") {
			rest.push(arg, ...remaining);
			break;
		}
		if (arg !== "--agent-dir") { rest.push(arg); continue; }
		agentDir = remaining.next().value;
		if (!agentDir) return { kind: "error", message: "--agent-dir requires a directory" };
	}
	return { kind: "ok", args: rest, agentDir };
}
