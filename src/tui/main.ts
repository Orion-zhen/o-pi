#!/usr/bin/env bun
import { Command } from "commander";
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
	const command = new Command("opi")
		.description("启动 opi 全屏终端界面")
		.option("--cwd <PATH>", "本机目录或远程工作区地址", process.cwd())
		.option("--agent-dir <PATH>", "配置目录，优先于 PI_CODING_AGENT_DIR")
		.helpOption("-h, --help", "显示帮助")
		.parse();
	const { cwd, agentDir } = command.opts<{ cwd: string; agentDir?: string }>();
	if (!process.stdin.isTTY || !process.stdout.isTTY) command.error("opi 需要在交互式终端中运行。");
	if (agentDir === "") command.error("配置目录不能为空。");
	await initializeApplication(agentDir);
	const [{ AppHost }, { ProcessTerminal }, { Workbench }] = await Promise.all([
		import("../harness/runtime/host/host.ts"), import("@earendil-works/pi-tui"), import("./workbench/workbench.ts"),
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
