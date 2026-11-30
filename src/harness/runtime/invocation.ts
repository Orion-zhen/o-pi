import path from "node:path";
import { fileURLToPath } from "node:url";
import { installationRoot, packaging } from "./paths.ts";

const daemonFlag = "--opi-discord-daemon";

/** 系统 Bun 执行分发入口时，不加载工作区的 .env 和 bunfig.toml。 */
export function packagedBunFlags(platform: NodeJS.Platform) {
	return ["--no-env-file", `--config=${platform === "win32" ? "NUL" : "/dev/null"}`];
}

export function childInvocation(args: string[]): { command: string; args: string[] } {
	switch (packaging) {
		case "source":
			return { command: "bun", args: [path.join(installationRoot(), "src/harness/runtime/headless.ts"), ...args] };
		case "binary":
			return { command: process.execPath, args };
		case "directory": {
			// 目录包将本模块打进入口文件，因此 import.meta.url 指向该入口。
			const flags = process.versions.bun ? packagedBunFlags(process.platform) : [];
			return { command: process.execPath, args: [...flags, fileURLToPath(import.meta.url), ...args] };
		}
	}
}

export function coordinatorInvocation(endpoint: string) {
	const args = [daemonFlag, endpoint];
	if (!process.versions.electron) return { ...childInvocation(args), env: process.env };
	const entry = process.argv[1];
	if (!entry) throw new Error("Desktop 缺少后台入口。");
	return { command: process.execPath, args: [entry, ...args], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } };
}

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
