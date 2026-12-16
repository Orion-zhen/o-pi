import { isRemoteLocation } from "../../harness/workspace/remote/connections/target.ts";
import { directoryExists } from "../../harness/workspace/filesystem/platform/node/native-filesystem.ts";
import { homedir, userInfo } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import type { WorkspaceInfo } from "../../protocol/session-snapshot.ts";

/** 只在历史刷新时查询目录。活动变化只影响置顶顺序和未落盘工作区的可见性。 */
export async function readWorkspaces(history: Set<string>, active: ReadonlySet<string>) {
	const homeDirectory = homedir();
	const username = userInfo().username;
	const entries = new Map<string, WorkspaceInfo>();
	await Promise.all([...history.union(active)].map(async path => {
		if (isRemoteLocation(path)) {
			entries.set(path, { path, exists: null });
			return;
		}
		const exists = await directoryExists(path);
		const fromHome = relative(homeDirectory, path);
		const inHome = fromHome !== ".." && !fromHome.startsWith(`..${sep}`) && !isAbsolute(fromHome);
		entries.set(path, { path, exists, ...(inHome && { home: { username, suffix: fromHome ? sep + fromHome : "" } }) });
	}));
	return (inUse: ReadonlySet<string>) => {
		const visible: WorkspaceInfo[] = [];
		for (const path of new Set([...inUse, ...history])) {
			const entry = entries.get(path);
			if (entry) visible.push(inUse.has(path) ? { ...entry, inUse: true } : entry);
		}
		return visible;
	};
}
