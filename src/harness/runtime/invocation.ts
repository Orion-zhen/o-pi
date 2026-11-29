import path from "node:path";
import { fileURLToPath } from "node:url";
import { installationRoot, packaging } from "./paths.ts";

/** 系统 Bun 执行分发入口时，不加载工作区的 .env 和 bunfig.toml。 */
export function packagedBunFlags(platform: NodeJS.Platform) {
	return ["--no-env-file", `--config=${platform === "win32" ? "NUL" : "/dev/null"}`];
}

/** 源码运行共享无界面入口，分发产物复用当前运行时和打包入口。 */
export function childInvocation(args: string[]): { command: string; args: string[]; env?: NodeJS.ProcessEnv } {
	if (process.versions.electron !== undefined) {
		const desktopEntry = process.argv[1];
		if (desktopEntry === undefined) throw new Error("Desktop 缺少后台入口。");
		return { command: process.execPath, args: [desktopEntry, ...args], env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } };
	}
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

/** 在应用启动前分流子代理和 Discord 协调进程。 */
export async function runChildProcess(): Promise<boolean> {
	if (process.argv[2] !== "--opi-discord-daemon" && process.env.PI_SUBAGENT_CHILD !== "1") return false;
	await import("./headless.ts");
	return true;
}
