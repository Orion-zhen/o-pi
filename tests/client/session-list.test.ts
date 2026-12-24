import { expect, it } from "vitest";
import { sessionList } from "../../src/client/session-list.ts";

it("历史按修改时间排列，已打开的会话沿用磁盘标题并按 ID 切换，不恢复已删除的空闲会话", () => {
	const cwd = "/project";
	const cold = { cwd, path: "/cold.jsonl", title: "未打开", modified: "2026-09-18T00:00:00.000Z" };
	const opened = { cwd, path: "/open.jsonl", title: "磁盘新标题", modified: "2026-09-19T00:00:00.000Z" };
	const activity = { ...opened, sessionId: "open", title: "内存旧标题", state: "idle" as const, completedAt: 0 };
	const rows = sessionList(cwd, [cold, opened], [activity, { ...activity, sessionId: "deleted", path: "/deleted.jsonl" }], "open");
	expect(rows).toMatchObject([
		{ target: { id: "open" }, title: "磁盘新标题", selected: true },
		{ target: { path: cold.path }, selected: false },
	]);
});
