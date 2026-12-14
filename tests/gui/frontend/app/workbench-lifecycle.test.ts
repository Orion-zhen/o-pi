import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import type { GuiConnection } from "../../../../src/gui/shared/protocol/connection.ts";
import type { ClientEvent } from "../../../../src/protocol/events.ts";
import { connectGui } from "../../../../src/gui/frontend/connection/connection.ts";
import { useGui } from "../../../../src/gui/frontend/app/use-gui.ts";
import { readGuiDefaults } from "../../../../src/host/config/preferences.ts";
import { statsReport } from "../../../helpers/report-fixtures.ts";
import { sessionSnapshot } from "../../../helpers/snapshot-fixture.ts";
import { useReactFixture } from "../../helpers/react-fixture.ts";

vi.mock("../../../../src/gui/frontend/connection/connection.ts", () => ({ connectGui: vi.fn() }));
const render = useReactFixture(() => { vi.useRealTimers(); vi.resetAllMocks(); });

async function openGui() {
	Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
	vi.stubGlobal("localStorage", { getItem: () => null });
	vi.stubGlobal("sessionStorage", { getItem: () => null });
	Object.defineProperty(window, "matchMedia", { configurable: true, value: () => ({ matches: false }) });
	const defaults = readGuiDefaults();
	let emit: (event: ClientEvent) => void;
	const connection: GuiConnection = {
		send: async () => { throw new Error("未提供操作"); },
		query: async () => { throw new Error("未提供查询"); },
		close: vi.fn(),
	};
	const send = vi.spyOn(connection, "send").mockResolvedValue(undefined);
	const query = vi.spyOn(connection, "query").mockImplementation(async (request) => {
		switch (request.query) {
			case "guiConfig": return { state: "ready", path: "/gui.jsonc", content: null, defaults, value: defaults };
			case "workspaceGit": return null;
			case "workspaceFiles": return [];
			default: throw new Error(`未提供查询: ${request.query}`);
		}
	});
	const workspaceQueries = () => query.mock.calls.map(([request]) => request)
		.filter((request) => request.query === "workspaceFiles" || request.query === "workspaceGit" || request.query === "previewFile");
	vi.mocked(connectGui).mockImplementation((onStatus, onEvent) => { emit = onEvent; onStatus("connected"); return connection; });
	const receive = (...events: ClientEvent[]) => act(async () => { events.forEach(emit); });
	let gui: ReturnType<typeof useGui>;
	function View() { gui = useGui(); return null; }
	await render(createElement(View));
	return { receive, send, close: connection.close, query, workspaceQueries, navigation: () => gui.navigation, panels: () => gui.panels, selected: () => gui.session };
}

const session = { id: "first", cwd: "/workspace", path: "/sessions/first.jsonl" };
it("同一帧切换会话后接收新快照，忽略旧会话的迟到快照和删除事件", async () => {
	const { receive, selected, send } = await openGui();
	const next = { ...session, id: "second", path: "/sessions/second.jsonl" };
	await receive({ type: "selected", session });
	await receive(
		{ type: "selected", session: next },
		{ type: "sessionsDeleted", ids: [session.id], paths: [session.path] },
		{ type: "snapshot", value: { ...sessionSnapshot(), sessionId: next.id, cwd: next.cwd } },
	);
	await receive({ type: "snapshot", value: { ...sessionSnapshot(), sessionId: session.id, cwd: session.cwd } });
	expect(selected()).toMatchObject({ state: "ready", snapshot: { sessionId: next.id } });
	await selected()?.send({ action: "new" });
	expect(send).toHaveBeenLastCalledWith({ action: "new" }, next.id);
	await receive({ type: "sessionsDeleted", ids: [], paths: [next.path] });
	expect(selected()).toBeNull();
});

it("选择工作区后开始读取文件，工作区失效时暂停，恢复后重新加载", async () => {
	const { receive, query, workspaceQueries, navigation } = await openGui();
	expect(navigation().cwd).toBe("");
	expect(workspaceQueries()).toEqual([]);

	await receive({ type: "workspaceRoot", path: "/workspace" });
	expect(workspaceQueries()).toEqual([]);
	await receive({ type: "selected", session });
	expect(workspaceQueries()).toEqual([
		{ query: "workspaceFiles", cwd: session.cwd, path: "" },
		{ query: "workspaceGit", cwd: session.cwd },
	]);
	expect(navigation().workbench.directories[""]).toEqual({ state: "ready", value: [] });
	expect(navigation().workbench.git).toEqual({ state: "ready", value: null });

	query.mockClear();
	await receive({ type: "workspaces", value: [{ path: session.cwd, exists: false }] });
	expect(navigation().workspaceMissing).toBe(true);
	expect(workspaceQueries()).toEqual([]);

	await receive({ type: "workspaces", value: [{ path: session.cwd, exists: true }] });
	expect(workspaceQueries()).toHaveLength(2);
	expect(navigation().workbench.directories[""]).toEqual({ state: "ready", value: [] });
	expect(navigation().workbench.git).toEqual({ state: "ready", value: null });
});

it("窗口隐入后台时暂停刷新，恢复后刷新当前工作区的会话列表一次", async () => {
	vi.useFakeTimers();
	const { receive, send, close, navigation } = await openGui();
	expect(send).toHaveBeenCalledWith({ action: "sessions" }, null);
	await receive({ type: "selected", session });
	await receive({ type: "snapshot", value: { ...sessionSnapshot(), sessionId: session.id, cwd: session.cwd } });
	send.mockClear();
	Object.defineProperty(document, "visibilityState", { value: "hidden" });
	document.dispatchEvent(new window.Event("visibilitychange"));
	await act(async () => { await vi.advanceTimersByTimeAsync(200); });
	expect(send.mock.calls).toEqual([[{ action: "observe", visible: false }, null]]);

	Object.defineProperty(document, "visibilityState", { value: "visible" });
	document.dispatchEvent(new window.Event("visibilitychange"));
	window.dispatchEvent(new window.Event("focus"));
	send.mockClear();
	await act(async () => { await vi.advanceTimersByTimeAsync(200); });
	expect(send.mock.calls).toEqual([[{ action: "sessions" }, null]]);
	await act(async () => navigation().history.refreshSessions());
	expect(send).toHaveBeenLastCalledWith({ action: "sessions", force: true }, null);
	await render(null);
	expect(close).toHaveBeenCalledOnce();
});

it("切换报告后忽略迟到的统计，折叠面板时停止订阅", async () => {
	const { receive, panels, send, selected } = await openGui();
	await receive({ type: "selected", session }, { type: "snapshot", value: { ...sessionSnapshot(), sessionId: session.id } });
	await act(async () => { panels().setSessionPanelOpen(true); panels().selectTab("stats"); });
	expect(send).toHaveBeenLastCalledWith({ action: "observe", visible: true, report: "sessionStats" }, null);
	const report = { type: "sessionStats", value: statsReport, sessionId: session.id } as const;
	await receive(report);
	expect(selected()?.stats?.session.userTurns).toBe(12);
	await act(async () => panels().selectTab("telemetry"));
	expect(send).toHaveBeenLastCalledWith({ action: "observe", visible: true, report: "telemetry" }, null);
	await receive({ ...report, value: { ...statsReport, session: { ...statsReport.session, userTurns: 11 } } });
	expect(selected()?.stats?.session.userTurns).toBe(12);
	await act(async () => panels().setSessionPanelOpen(false));
	expect(send).toHaveBeenLastCalledWith({ action: "observe", visible: true }, null);
});
