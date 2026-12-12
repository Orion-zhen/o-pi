import { loadLspConfig } from "../../../harness/workspace/lsp/config/loader.ts";
import type { GuiLspServers } from "../../shared/lsp.ts";
import type { Worktree } from "./worktree.ts";

export async function readLspServers(tree: Worktree): Promise<GuiLspServers> {
	const loaded = await loadLspConfig(tree.configProject);
	return {
		path: loaded.path,
		servers: await Promise.all(loaded.config.servers.map(async (server) => ({
			id: server.id,
			languages: server.routes.map((route) => route.languageId),
			transport: server.transport.type === "stdio"
				? { ...server.transport, executable: await tree.executable(server.transport.command) }
				: server.transport,
		}))),
	};
}
