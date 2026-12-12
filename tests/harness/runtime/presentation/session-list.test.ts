import { describe, expect, it } from "vitest";
import { sessionList } from "../../../../src/harness/runtime/presentation/session-list.ts";
import type { SessionActivity } from "../../../../src/harness/runtime/presentation/protocol/state.ts";

describe("统一会话列表", () => {
	it("冷历史使用路径打开，已登记和未落盘会话使用 ID，不重复列出同一路径", () => {
		const history = [
			{ path: "/cold.jsonl", cwd: "/project", title: "冷历史", modified: "2026-09-18" },
			{ path: "/warm.jsonl", cwd: "/project", title: "磁盘新标题", modified: "2026-09-19" },
		];
		const activity: SessionActivity[] = [
			{ sessionId: "warm", path: "/warm.jsonl", cwd: "/project", title: "内存旧标题", state: "idle", completedAt: 0, modified: "2026-09-19T00:00:00.000Z" },
			{ sessionId: "empty", path: null, cwd: "/project", title: "未落盘", state: "idle", completedAt: 0, modified: "2026-09-19T00:00:00.000Z" },
		];
		const rows = sessionList(history, activity, "empty");
		expect(rows).toHaveLength(3);
		expect(rows.find((row) => row.path === "/cold.jsonl")).toMatchObject({ target: { path: "/cold.jsonl" }, selected: false });
		expect(rows.find((row) => row.path === "/warm.jsonl")).toMatchObject({ target: { id: "warm" }, title: "磁盘新标题" });
		expect(rows.find((row) => row.path === null)).toMatchObject({ target: { id: "empty" }, selected: true });
	});
	it("历史标题以磁盘为准，缺失的空闲历史不由活动记录恢复", () => {
		const history = [
			{ path: "/old.jsonl", cwd: "/project", title: "旧会话首条消息", modified: "2026-09-18" },
		];
		const activity: SessionActivity[] = [
			{ sessionId: "old", path: "/old.jsonl", cwd: "/project", title: "", state: "idle", completedAt: 0, modified: "2026-09-19T00:00:00.000Z" },
			{ sessionId: "fresh", path: "/fresh.jsonl", cwd: "/project", title: "", state: "idle", completedAt: 0, modified: "2026-09-19T00:00:00.000Z" },
		];
		const rows = sessionList(history, activity, "old");
		expect(rows.find((row) => row.path === "/old.jsonl")).toMatchObject({ title: "旧会话首条消息" });
		expect(rows.find((row) => row.path === "/fresh.jsonl")).toBeUndefined();
	});
});
