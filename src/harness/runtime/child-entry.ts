import { subagentChildMode } from "../subagent/constants.ts";
import { daemonFlag } from "./invocation.ts";

type ChildRole = "coordinator" | "subagent";

export function childRole(): ChildRole | undefined {
	if (process.argv[2] === daemonFlag) return "coordinator";
	if (subagentChildMode()) return "subagent";
}

export async function runChildProcess(role: ChildRole): Promise<void> {
	if (role === "coordinator") {
		const endpoint = process.argv[3];
		if (!endpoint) throw new Error("Discord presence coordinator endpoint is required.");
		const { runCoordinator } = await import("../discord-presence/coordinator-daemon.ts");
		await runCoordinator(endpoint);
		return;
	}
	const { runPiCli } = await import("./cli.ts");
	await runPiCli();
}
