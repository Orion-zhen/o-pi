import { appendFileSync, mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import type { ContextEditEntry } from "../../src/harness/session/history/types.ts";
import { SessionManager } from "../../src/harness/session/history/manager.ts";

export function createTestSession(cwd = process.cwd()) {
	const dir = mkdtempSync(join(tmpdir(), "opi-history-"));
	onTestFinished(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }));
	return SessionManager.create(cwd, dir);
}

/** 模拟 Pi 写入的正文替换，重新打开文件后由 opi 回放。 */
export function appendPiReplacement(manager: SessionManager, targetId: string, content: string) {
	const entry: ContextEditEntry = {
		type: "context_edit", id: `edit-${targetId}`, parentId: manager.getLeafId(), timestamp: new Date().toISOString(),
		targetId, replacement: { content },
	};
	appendFileSync(manager.getSessionFile(), JSON.stringify(entry) + "\n");
}
