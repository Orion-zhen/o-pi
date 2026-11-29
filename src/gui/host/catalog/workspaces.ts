import { isSshLocation } from "../../shared/workspace-location.ts";
import { stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import type { GuiWorkspaceInfo } from "../../shared/protocol/state.ts";

export async function workspaceExists(cwd: string): Promise<boolean> {
	try { return (await stat(cwd)).isDirectory(); }
	catch (error) {
		if (!(error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR"))) throw error;
		return false;
	}
}

export async function listWorkspaces(paths: string[], protectedPaths: string[]): Promise<GuiWorkspaceInfo[]> {
	const homeDirectory = homedir();
	const username = userInfo().username;
	const visible = [...new Set([...protectedPaths, ...paths].filter(Boolean))];
	return Promise.all(visible.map(async (cwd) => {
		if (isSshLocation(cwd)) return { path: cwd, exists: null };
		const exists = await workspaceExists(cwd);
		const fromHome = relative(homeDirectory, cwd);
		const inHome = fromHome !== ".." && !fromHome.startsWith(`..${sep}`) && !isAbsolute(fromHome);
		return {
			path: cwd,
			exists,
			...(inHome ? { home: { username, suffix: fromHome ? sep + fromHome : "" } } : {}),
		};
	}));
}
