import { app } from "electron";
import path from "node:path";
import { stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { remoteLocation } from "../../harness/workspace/remote/connections/target.ts";
import type { ClientAction } from "../../protocol/actions.ts";

type Navigation = Extract<ClientAction, { action: "workspace" | "openSession" }>;
type DesktopLaunch = Navigation | { file: string };
export const desktopScheme = "opi-desktop";

export function parseLaunchUrl(value: string): Navigation {
	const url = new URL(value);
	if (url.protocol !== `${desktopScheme}:` || url.username || url.password || url.port || url.hash || (url.pathname !== "" && url.pathname !== "/"))
		throw new Error("无效 Desktop 链接。");
	const [entry, extra] = url.searchParams;
	if (!entry || extra || !entry[1] || entry[1].includes("\0")) throw new Error("Desktop 链接只接受一个目标。");
	const [key, target] = entry;
	if (url.hostname === "session" && key === "id") return { action: "openSession", id: target };
	if (url.hostname === "workspace" && key === "path" && (remoteLocation(target) || path.isAbsolute(target))) return { action: "workspace", path: target };
	if (url.hostname === "session" && key === "path" && path.isAbsolute(target)) return { action: "openSession", path: target };
	throw new Error("Desktop 链接仅支持本机绝对路径、远程工作区或会话 ID。");
}

function parseLaunchArguments(argv: string[], cwd: string): DesktopLaunch[] {
	const args = argv.slice(1);
	if (process.defaultApp) {
		const index = args.findIndex((arg) => !arg.startsWith("-") && path.resolve(cwd, arg) === app.getAppPath());
		if (index === -1) throw new Error("无法定位 Desktop 应用入口。");
		args.splice(index, 1);
	}
	const targets: DesktopLaunch[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (!arg) continue;
		if (arg.toLowerCase().startsWith(`${desktopScheme}:`)) targets.push(parseLaunchUrl(arg));
		else if (arg.startsWith("file://")) targets.push({ file: fileURLToPath(arg) });
		else if (path.isAbsolute(arg)) targets.push({ file: arg });
		else if (arg === "--workspace" || arg === "--session") {
			const value = args[++index];
			if (!value || value.startsWith("--")) throw new Error(`${arg} 需要路径。`);
			const target = arg === "--workspace" && remoteLocation(value) ? value : path.resolve(cwd, value);
			targets.push(arg === "--workspace" ? { action: "workspace", path: target } : { action: "openSession", path: target });
		}
	}
	return targets;
}

type Open = (action: Navigation) => Promise<void>;

async function fileAction(file: string): Promise<Navigation> {
	return (await stat(file)).isDirectory() ? { action: "workspace", path: file } : { action: "openSession", path: file };
}

export function installDesktopLaunch(focus: () => void, report: (error: unknown) => void) {
	const queue: DesktopLaunch[] = [];
	let open: Open | undefined | null; // undefined 等待后端，null 表示后端已退出。
	async function drain() {
		// 保留队首直到导航完成，期间新增的请求只入队。
		while (open && queue[0]) {
			const target = queue[0];
			try {
				const action = "file" in target ? await fileAction(target.file) : target;
				await open?.(action);
			} catch (error) { if (open !== null) report(error); }
			queue.shift();
		}
	}
	const enqueue = (target: DesktopLaunch) => {
		if (open === null) return;
		if (queue.push(target) === 1) void drain();
	};
	const receive = (parse: () => DesktopLaunch[]) => {
		try { for (const target of parse()) enqueue(target); }
		catch (error) { void app.whenReady().then(() => report(error)); }
	};
	app.on("open-url", (event, url) => { event.preventDefault(); receive(() => [parseLaunchUrl(url)]); focus(); });
	app.on("open-file", (event, file) => { event.preventDefault(); enqueue({ file }); focus(); });
	app.on("second-instance", (_event, argv, cwd) => {
		receive(() => parseLaunchArguments(argv, cwd));
		focus();
	});
	app.on("activate", focus);
	receive(() => parseLaunchArguments(process.argv, process.cwd()));
	return {
		enqueue,
		ready(handler: Open) { open = handler; void drain(); },
		stop() { open = null; queue.length = 0; },
	};
}
