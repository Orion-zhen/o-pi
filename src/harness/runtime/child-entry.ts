import { daemonFlag } from "./invocation.ts";

export async function runChildProcess(): Promise<boolean> {
	if (process.argv[2] === daemonFlag) {
		const endpoint = process.argv[3];
		if (!endpoint) throw new Error("Discord presence coordinator endpoint is required.");
		const { runCoordinator } = await import("../discord-presence/coordinator-daemon.ts");
		await runCoordinator(endpoint);
		return true;
	}
	if (process.env.PI_SUBAGENT_CHILD !== "1") return false;
	const { runPiCli } = await import("./cli.ts");
	await runPiCli();
	return true;
}
