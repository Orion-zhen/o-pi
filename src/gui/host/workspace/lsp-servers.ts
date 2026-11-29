import { loadLspConfig } from "../../../harness/lsp/config/loader.ts";
import { findLspExecutable } from "../../../harness/lsp/executable.ts";
import type { GuiLspServers } from "../../shared/lsp.ts";
import type { Worktree } from "./workspace-path.ts";

export async function readLspServers(cwd: Worktree): Promise<GuiLspServers> {
	const remote = "host" in cwd;
	const loaded = await loadLspConfig(remote ? undefined : cwd.root);
	const executable = remote ? cwd.executable : (command: string) => findLspExecutable(command, cwd.root);
	return {
		path: loaded.path,
		servers: await Promise.all(loaded.config.servers.map(async (server) => ({
			id: server.id,
			languages: server.routes.map((route) => route.languageId),
			transport: server.transport.type === "stdio"
				? { ...server.transport, executable: await executable(server.transport.command) }
				: server.transport,
		}))),
	};
}
