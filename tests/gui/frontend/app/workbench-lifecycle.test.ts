import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import type { GuiConnection } from "../../../../src/gui/shared/protocol/connection.ts";
import type { ClientEvent } from "../../../../src/protocol/events.ts";
import { connectGui } from "../../../../src/gui/frontend/connection/connection.ts";
import { useGui } from "../../../../src/gui/frontend/app/use-gui.ts";
import { useSessionHistory, type SessionHistoryView } from "../../../../src/gui/frontend/features/sessions/session-history.tsx";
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
	const query = vi.spyOn(connection, "query").mockImplementation(async ({ value: request }) => {
		switch (request.query) {
			case "guiConfig": return { state: "ready", path: "/gui.jsonc", content: null, defaults, value: defaults };
			case "workspaceGit": return null;
			case "searchSessions": return { hits: [], done: true, total: 0, scanned: 0 };
			case "previewFile": return { path: request.path, content: { kind: "text", text: "文件" }, diffs: [] };
			case "workspaceFiles": return [];
			default: throw new Error(`未提供查询: ${request.query}`);
		}
	});
	const workspaceQueries = () => query.mock.calls.map(([request]) => request.value)
		.filter((request) => request.query === "workspaceFiles" || request.query === "workspaceGit" || request.query === "previewFile");
	vi.mocked(connectGui).mockImplementation((onStatus, onEvent) => { emit = onEvent; onStatus("connected"); return connection; });
	const receive = (...events: ClientEvent[]) => act(async () => { events.forEach(emit); });
	let gui: ReturnType<typeof useGui>;
	let history: SessionHistoryView;
	function View() { gui = useGui(); history = useSessionHistory(gui.navigation); return null; }
	await render(createElement(View));
	return { receive, send, close: connection.close, query, workspaceQueries, navigation: () => gui.navigation, inspector: () => gui.inspector, history: () => history, selected: () => gui.session };
}

const session = { id: "first", cwd: "/workspace", path: "/sessions/first.jsonl" };
it("删除当前会话并切换后，同帧的新快照和后续操作归属新会话", async () => {
	const { receive, selected, send } = await openGui();
	const next = { ...session, id: "second", path: "/sessions/second.jsonl" };
	await receive({ type: "selected", session });
	await receive(
		{ type: "selected", session: next },
		{ type: "sessionsDeleted", ids: [session.id], paths: [session.path] },
		{ type: "snapshot", value: { ...sessionSnapshot(), sessionId: next.id, cwd: next.cwd } },
	);
	expect(selected()).toMatchObject({ state: "ready", snapshot: { sessionId: next.id } });
	await selected()?.send({ action: "new" });
	expect(send).toHaveBeenLastCalledWith({ sessionId: next.id, value: { action: "new" } });
	await receive({ type: "sessionsDeleted", ids: [], paths: [next.path] });
	expect(selected()).toBeNull();
});

it("仅按路径删除也清理已打开会话的活动，不在切换后留下未读记录", async () => {
	const { receive, navigation, selected } = await openGui();
	const next = { ...session, id: "second", path: "/sessions/second.jsonl" };
	const activity = [session, next].map(({ id, path, cwd }) => ({ sessionId: id, path, cwd, title: id, state: "idle" as const, completedAt: 1, modified: "" }));
	await receive({ type: "selected", session }, { type: "activity", value: activity });
	await receive({ type: "selected", session: next });
	await receive({ type: "sessionsDeleted", ids: [], paths: [session.path] });
	expect(navigation().activity.map(item => item.sessionId)).toEqual([next.id]);
	expect(selected()?.target.id).toBe(next.id);
});

it("选择工作区后开始读取文件，工作区失效时暂停，恢复后重新加载", async () => {
	const { receive, query, workspaceQueries, navigation } = await openGui();
	expect(navigation().cwd).toBe("");
	expect(workspaceQueries()).toEqual([]);

	await receive({ type: "workspaceRoot", path: "/workspace" });
	expect(workspaceQueries()).toEqual([]);
	await receive({ type: "selected", session });
	expect(workspaceQueries()).toEqual(expect.arrayContaining([
		{ query: "workspaceFiles", cwd: session.cwd, path: "" },
		{ query: "workspaceGit", cwd: session.cwd },
	]));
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
	const { receive, send, close, history } = await openGui();
	expect(send).toHaveBeenCalledWith({ sessionId: null, value: { action: "sessions" } });
	await receive({ type: "selected", session });
	await receive({ type: "snapshot", value: { ...sessionSnapshot(), sessionId: session.id, cwd: session.cwd } });
	send.mockClear();
	Object.defineProperty(document, "visibilityState", { value: "hidden" });
	document.dispatchEvent(new window.Event("visibilitychange"));
	await act(async () => { await vi.advanceTimersByTimeAsync(200); });
	expect(send.mock.calls).toEqual([[{ sessionId: null, value: { action: "observe", visible: false } }]]);

	Object.defineProperty(document, "visibilityState", { value: "visible" });
	document.dispatchEvent(new window.Event("visibilitychange"));
	window.dispatchEvent(new window.Event("focus"));
	send.mockClear();
	await act(async () => { await vi.advanceTimersByTimeAsync(200); });
	expect(send.mock.calls).toEqual([[{ sessionId: null, value: { action: "sessions" } }]]);
	await act(async () => history().list.refresh(true));
	expect(send).toHaveBeenLastCalledWith({ sessionId: null, value: { action: "sessions", force: true } });
	await render(null);
	expect(close).toHaveBeenCalledOnce();
});

it("其他工作区变化不打断历史搜索，当前工作区和全局失效会重新查询", async () => {
	vi.useFakeTimers();
	const { receive, query, history } = await openGui();
	const searches = () => query.mock.calls.filter(([request]) => request.value.query === "searchSessions");
	await receive({ type: "selected", session });
	await act(async () => history().setText("正文"));
	await act(async () => vi.advanceTimersByTimeAsync(100));
	await receive({ type: "historyInvalidated", workspaces: ["/other"] });
	await act(async () => vi.advanceTimersByTimeAsync(150));
	expect(searches()).toHaveLength(1);
	expect(history().list.search?.state).toBe("done");
	for (const workspaces of [[session.cwd], null]) {
		await receive({ type: "historyInvalidated", workspaces });
		await act(async () => vi.advanceTimersByTimeAsync(250));
	}
	expect(searches()).toHaveLength(3);
});

it("远端未就绪不打开文件，关闭预览后恢复上一个会话报告", async () => {
	const { receive, navigation, inspector, send, workspaceQueries } = await openGui();
	const remote = { ...session, cwd: "ssh://devbox/work" };
	const value = { ...sessionSnapshot(), sessionId: remote.id, cwd: remote.cwd };
	await receive({ type: "selected", session: remote });
	expect(navigation().workbench.canRead).toBe(false);
	await receive({ type: "snapshot", value: { ...value, remoteDisconnected: true } });
	await act(async () => { navigation().openFile("README.md"); });
	expect(workspaceQueries()).toEqual([]);
	expect(inspector().open).toBe(false);
	await receive({ type: "snapshot", value: { ...value, remoteDisconnected: false } });
	expect(navigation().workbench.canRead).toBe(true);
	await act(async () => { inspector().setOpen(true); inspector().selectTab("stats"); });
	await act(async () => { navigation().openFile("README.md"); });
	expect(inspector().content).toMatchObject({ kind: "file", preview: { path: "README.md" } });
	expect(send).toHaveBeenLastCalledWith({ sessionId: null, value: { action: "observe", visible: true } });
	await act(async () => inspector().closeFile());
	expect(inspector().content.kind).toBe("stats");
	expect(inspector().open).toBe(false);
	await act(async () => inspector().setOpen(true));
	expect(send).toHaveBeenLastCalledWith({ sessionId: null, value: { action: "observe", visible: true, report: "sessionStats" } });
});

it("切换报告后忽略迟到的统计，折叠面板时停止订阅", async () => {
	const { receive, inspector, send, selected } = await openGui();
	await receive({ type: "selected", session }, { type: "snapshot", value: { ...sessionSnapshot(), sessionId: session.id } });
	await act(async () => { inspector().setOpen(true); inspector().selectTab("stats"); });
	expect(send).toHaveBeenLastCalledWith({ sessionId: null, value: { action: "observe", visible: true, report: "sessionStats" } });
	const report = { type: "sessionStats", value: statsReport, sessionId: session.id } as const;
	await receive(report);
	expect(selected()?.stats?.session.userTurns).toBe(12);
	await act(async () => inspector().selectTab("telemetry"));
	expect(send).toHaveBeenLastCalledWith({ sessionId: null, value: { action: "observe", visible: true, report: "telemetry" } });
	await receive({ ...report, value: { ...statsReport, session: { ...statsReport.session, userTurns: 11 } } });
	expect(selected()?.stats?.session.userTurns).toBe(12);
	await act(async () => inspector().setOpen(false));
	expect(send).toHaveBeenLastCalledWith({ sessionId: null, value: { action: "observe", visible: true } });
});
