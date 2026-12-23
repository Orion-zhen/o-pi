import { createElement } from "react";
import { renderWithTooltip } from "../../../helpers/render.ts";
import { describe, expect, it } from "vitest";
import { WorkspacePicker } from "../../../../../src/gui/frontend/features/workspace/workspace-picker.tsx";
import { workspaceActivities, type SessionReadState } from "../../../../../src/gui/frontend/features/sessions/use-session-activity.ts";

function activity(sessionId: string, cwd: string, state: SessionReadState["state"], unread = false): SessionReadState {
	return { sessionId, cwd, state, unread, path: `/sessions/${sessionId}.jsonl`, title: sessionId, completedAt: unread ? 1 : 0, modified: "2026-09-19T00:00:00.000Z" };
}

describe("工作区切换边框", () => {
	it.each([
		{ items: [activity("A", "/a", "running")], state: "idle" },
		{ items: [activity("B", "/b", "loading")], state: "running" },
		{ items: [activity("A", "/a", "idle", true), activity("B", "/b", "running")], state: "running" },
		{ items: [activity("B", "/b", "idle", true), activity("C", "/c", "running")], state: "unread" },
		{ items: [activity("B", "/b", "waiting"), activity("A", "/a", "idle", true)], state: "waiting" },
	])("$state: $items", ({ items, state }) => {
		for (const compact of [false, true]) {
			const document = renderWithTooltip(createElement(WorkspacePicker, {
				gui: { cwd: "/a", workspaceRoot: "/a", directoryPicker: undefined, activity: items, workspaces: [], remoteProtocols: ["ssh"],
					connected: true, globalSend: async () => {}, globalQuery: async () => { throw new Error("不应查询"); } },
				close: () => {}, compact,
			}));
			expect(document.querySelector(".workspace-select.activity-frame > .activity-border")?.getAttribute("data-activity")).toBe(state);
			expect(document.querySelector(".workspace-select .approval-marker") !== null).toBe(state === "waiting");
		}
	});
});

it("工作区优先提醒审批，恢复执行和读取结果后更新状态", () => {
	const items = [activity("A", "/a", "loading"), activity("B", "/a", "waiting"), activity("C", "/a", "idle", true), activity("D", "/b", "running")];
	expect(workspaceActivities(items).get("/a")).toBe("waiting");
	items[1] = activity("B", "/a", "idle");
	expect(workspaceActivities(items).get("/a")).toBe("running");
	items[0] = activity("A", "/a", "idle");
	expect(workspaceActivities(items).get("/a")).toBe("unread");
	items[2] = activity("C", "/a", "idle");
	expect(workspaceActivities(items).get("/a")).toBe("idle");
	expect(workspaceActivities(items).get("/b")).toBe("running");
});
