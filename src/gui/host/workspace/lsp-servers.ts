import path from "node:path";
import type { Worktree } from "./workspace-path.ts";
import which from "which";
import { loadLspConfig } from "../../../harness/lsp/config/loader.ts";
import type { GuiLspServers } from "../../shared/lsp.ts";

export async function readLspServers(cwd: Worktree): Promise<GuiLspServers> {
	const loaded = await loadLspConfig(cwd.root, "host" in cwd ? cwd.homeDirectory : undefined);
	return {
		path: loaded.path,
		servers: await Promise.all(loaded.config.servers.map(async (server) => ({
			id: server.id,
			languages: server.routes.map((route) => route.languageId),
			transport: server.transport.type === "stdio"
				? { ...server.transport, executable: "host" in cwd ? await cwd.executable(server.transport.command) : await findExecutable(server.transport.command, cwd.root) }
				: server.transport,
		}))),
	};
}

async function findExecutable(command: string, cwd: string): Promise<string | null> {
	const windows = process.platform === "win32";
	const explicit = command.includes("/") || command.includes(path.sep);
	// 按工作区解析相对 PATH，不改变共享进程的工作目录。Unix 的缺省 PATH 与 spawn 一致。
	const directories = explicit ? [""] : [
		...(windows ? [cwd] : []),
		...(process.env.PATH ?? (windows ? "" : "/usr/bin:/bin")).split(path.delimiter),
	];
	for (const entry of directories) {
		const directory = /^".*"$/.test(entry) ? entry.slice(1, -1) : entry;
		const executable = await which(path.resolve(cwd, directory, command), { nothrow: true });
		if (executable !== null) return executable;
	}
	return null;
}
