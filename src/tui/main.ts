#!/usr/bin/env bun
import { parseTuiArgs } from "./args.ts";
import { childRole, runChildProcess } from "../harness/runtime/child/entry.ts";
import { initializeApplication } from "../harness/runtime/initialize.ts";

process.title = "opi";
const role = childRole();
if (role) await runChildProcess(role);
else await main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});

async function main() {
	const { cwd, agentDir } = parseTuiArgs(process.argv.slice(2));
	if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("opi 需要在交互式终端中运行。");
	await initializeApplication(agentDir);
	const [{ AppHost }, { ProcessTerminal }, { Workbench }] = await Promise.all([
		import("../host/app-host.ts"), import("@earendil-works/pi-tui"), import("./workbench/workbench.ts"),
	]);
	const host = new AppHost();
	const { promise, resolve: quit } = Promise.withResolvers<void>();
	const ui = new Workbench(new ProcessTerminal(), host.createClient(), quit);
	process.once("SIGINT", quit);
	process.once("SIGTERM", quit);
	try {
		ui.start();
		await Promise.race([promise, host.start(cwd)]);
		await promise;
	} finally {
		process.off("SIGINT", quit);
		process.off("SIGTERM", quit);
		try { await ui.terminal.drainInput(); }
		finally {
			ui.stop({ preserveScreen: true });
			await host.dispose();
		}
	}
}
