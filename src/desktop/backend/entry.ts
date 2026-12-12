import { childRole, runChildProcess } from "../../harness/runtime/child/entry.ts";

async function main(): Promise<void> {
	const role = childRole();
	if (role === "coordinator") return runChildProcess(role);

	const { initializeDesktopWorker } = await import("./services/runtime.ts");
	const closeServices = await initializeDesktopWorker();
	if (role === "subagent") {
		try { await runChildProcess(role); } finally { closeServices(); }
		// 输出已排空，结束 Utility Process 的宿主消息循环。
		process.exit();
	}
	const cwd = process.argv[2];
	if (!cwd) throw new Error("Desktop 缺少启动目录。");
	const { runDesktopBackend } = await import("./gui.ts");
	runDesktopBackend(cwd);
}

await main();
