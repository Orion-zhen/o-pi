import type { SessionManager } from "./manager.ts";
import { CURRENT_SESSION_VERSION } from "./types.ts";

/** 只导出当前分支。保留源条目 ID、附加字段和父会话信息。 */
export function serializeSessionBranch(manager: Pick<SessionManager, "getHeader" | "getBranch" | "getCwd">): string {
	const header = manager.getHeader();
	if (!header) throw new Error("会话头不存在。");
	const entries: object[] = [{ ...header, version: CURRENT_SESSION_VERSION, timestamp: new Date().toISOString(), cwd: manager.getCwd() }];
	let parentId: string | null = null;
	for (const entry of manager.getBranch()) {
		entries.push({ ...entry, parentId });
		parentId = entry.id;
	}
	return entries.map(entry => JSON.stringify(entry)).join("\n") + "\n";
}
