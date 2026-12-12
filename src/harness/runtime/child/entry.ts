import { hostServices } from "../../platform/process/host-services.ts";
import { subagentChildMode } from "../../tools/subagent/constants.ts";
import { daemonFlag } from "../../platform/process/invocation.ts";

type ChildRole = "coordinator" | "subagent";

export function childRole(): ChildRole | undefined {
	if (process.argv[2] === daemonFlag) return "coordinator";
	if (subagentChildMode()) return "subagent";
}

export async function runChildProcess(role: ChildRole): Promise<void> {
	if (role === "coordinator") {
		const endpoint = process.argv[3];
		if (!endpoint) throw new Error("Discord presence coordinator endpoint is required.");
		const { runCoordinator } = await import("../../integrations/discord-presence/coordinator/daemon.ts");
		await runCoordinator(endpoint);
		return;
	}
	const { initializeApplication } = await import("../initialize.ts");
	if (!hostServices) await initializeApplication();
	const { runChild } = await import("./subagent.ts");
	await runChild();
}
