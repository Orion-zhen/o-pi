import { describe, expect, it } from "vitest";
import type { SessionInfo } from "../../../src/harness/session/history/types.ts";
import { syncPeer } from "./sync-fixture.ts";

const history: SessionInfo[] = Array.from({ length: 400 }, (_, index) => ({
	path: `/project/sessions/${index}.jsonl`, cwd: "/project", title: `会话-${index}`, modified: "2026-09-19T00:00:00Z",
}));

describe("会话目录传输", () => {
	it("摘要相同不传补丁，正文搜索失效通过独立通知传递", async () => {
		const peer = syncPeer();
		await peer.push({ type: "sessions", value: history });
		await peer.push({ type: "sessions", value: history.map(session => ({ ...session })) });
		expect(peer.frames).toHaveLength(1);
		await peer.push({ type: "historyInvalidated", workspaces: ["/project"] });
		expect(peer.frames[1]?.events).toEqual([{ type: "historyInvalidated", workspaces: ["/project"] }]);
	});
	it("背压期间合并失效工作区，全量失效不被后续局部通知覆盖", async () => {
		const peer = syncPeer();
		const invalidate = (workspaces: string[] | null) => peer.push({ type: "historyInvalidated", workspaces });
		for (let index = 0; index < 4; index++) await invalidate(["/project"]);
		await invalidate(["/a"]);
		await invalidate(["/b"]);
		await peer.acknowledge(1);
		expect(peer.events.at(-1)).toEqual({ type: "historyInvalidated", workspaces: ["/a", "/b"] });
		await invalidate(null);
		await invalidate(["/c"]);
		await peer.acknowledge(2);
		expect(peer.events.at(-1)).toEqual({ type: "historyInvalidated", workspaces: null });
	});
	it("首次全量，旧会话完成移到顶部时只传变化内容，保留顺序和未变化对象", async () => {
		const peer = syncPeer();
		await peer.push({ type: "sessions", value: history });
		const initial = peer.sessions();
		const changed = [{ path: "/project/sessions/399.jsonl", cwd: "/project", title: "已完成", modified: "2026-09-20T00:00:00Z" }, ...history.slice(0, 399)];
		await peer.push({ type: "sessions", value: changed });
		expect(peer.sessions()).toEqual(changed);
		expect(initial).toEqual(history);
		expect(peer.sessions()?.[1]).toBe(initial?.[0]);
		expect(JSON.stringify(peer.frames[1]).length).toBeLessThan(JSON.stringify(peer.frames[0]).length / 10);
	});
	it("背压合并期间基于最后发送的目录生成增量，不引用被丢弃的中间状态", async () => {
		const peer = syncPeer();
		for (let index = 0; index < 10; index++) await peer.push({ type: "sessions", value: history.slice(index) });
		expect(peer.frames).toHaveLength(4);
		await peer.acknowledge(4);
		expect(peer.frames).toHaveLength(5);
		expect(peer.sessions()).toEqual(history.slice(9));
	});
	it("支持外部删除全部历史、工作区状态变化和重排，重连重新提供全量", async () => {
		const peer = syncPeer();
		await peer.push({ type: "sessions", value: history });
		await peer.push({ type: "sessions", value: [] });
		expect(peer.sessions()).toEqual([]);
		await peer.push({ type: "workspaces", value: [{ path: "/a", exists: true }, { path: "/b", exists: true }] });
		const changed = [{ path: "/b", exists: false }, { path: "/c", exists: true }, { path: "/a", exists: true }];
		await peer.push({ type: "workspaces", value: changed });
		expect(peer.events.at(-1)).toEqual({ type: "workspaces", value: changed });
		const reconnected = syncPeer();
		await reconnected.push({ type: "sessions", value: history });
		expect(reconnected.frames[0]).toEqual({ kind: "frame", id: 1, events: [{ type: "sessions", value: history }] });
	});
});
