import path from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { MessagePayloads } from "../../../src/harness/runtime/presentation/projection/payloads.ts";
import type { GuiControl } from "../../../src/gui/shared/protocol/connection.ts";
import type { Page } from "@playwright/test";
import type { GuiFrameEvent } from "../../../src/gui/shared/protocol/sync.ts";
import type { ClientQuery } from "../../../src/harness/runtime/presentation/protocol/queries.ts";
import type { SessionSnapshot } from "../../../src/harness/runtime/presentation/protocol/state.ts";
import type { HistoryEntry } from "../../../src/harness/runtime/presentation/messages/types.ts";
import { GuiChannel } from "../../../src/gui/host/channel.ts";
import { readGuiDefaults } from "../../../src/harness/runtime/host/config/preferences.ts";
import { assistant } from "../../helpers/transcript-fixtures.ts";
import { sessionSnapshot } from "../../helpers/snapshot-fixture.ts";

export function liveSnapshot(): SessionSnapshot {
	const entries: HistoryEntry[] = [];
	const payloads = new MessagePayloads();
	const append = (message: AgentMessage) => entries.push({ id: `entry-${entries.length}`, parentId: entries.at(-1)?.id ?? null,
		type: "message", timestamp: new Date(message.timestamp).toISOString(), messages: [payloads.message(message)], label: undefined });
	append({ role: "user", content: "检查项目并持续报告进度", timestamp: 1 });
	for (let index = 0; index < 220; index++) {
		const file = `module-${index}.ts`;
		const code = Array.from({ length: 60 }, (_, line) => `export const value${line} = { index: ${index}, text: "检查状态 ${line}" };`).join("\n");
		append({ ...assistant([
			...(index % 20 === 0 ? [{ type: "text" as const, text: `检查第 ${index / 20 + 1} 组文件。` }] : []),
			{ type: "toolCall", id: `read-${index}`, name: "read", arguments: { path: file } },
		]), timestamp: index * 2 + 2 });
		append({ role: "toolResult", toolCallId: `read-${index}`, toolName: "read", isError: false, timestamp: index * 2 + 3,
			content: [{ type: "text", text: code }], details: {
				path: file, total_lines: 60, segments: [{ content: code, start_line: 1, end_line: 60 }],
			} });
	}
	const snapshot = sessionSnapshot();
	return {
		...snapshot, leafId: entries.at(-1)?.id ?? null, sessionId: "live-perf", name: "长轮次交互",
		canChangeSession: false, running: true, streaming: true,
		contextEntryIds: entries.map((entry) => entry.id), entries,
		streamingMessage: { ...assistant([{ type: "thinking", thinking: "继续检查" }], "pending"), timestamp: 1000 },
		thinking: "high",
	};
}

/** 回放协议事件，保留正式 GUI、增量合并和浏览器渲染，不执行模型或工具。 */
export async function replayTranscript(page: Page, snapshot: SessionSnapshot | null) {
	const origin = "http://127.0.0.1:43177";
	const defaults = readGuiDefaults();
	await page.route(`${origin}/**`, async (route) => {
		const url = new URL(route.request().url());
		if (url.pathname === "/api/action") { await route.fulfill({ json: null }); return; }
		if (url.pathname === "/api/query") {
			const { value } = route.request().postDataJSON() as { value: ClientQuery };
			switch (value.query) {
				case "guiConfig": await route.fulfill({ json: { state: "ready", path: "/fixture/gui.jsonc", content: null, defaults, value: defaults } }); return;
				case "workspaceGit": await route.fulfill({ json: null }); return;
				case "workspaceFiles": case "complete": await route.fulfill({ json: [] }); return;
				default: throw new Error(`回放未提供查询: ${value.query}`);
			}
		}
		await route.fulfill({ path: path.resolve("dist/gui", url.pathname === "/" ? "index.html" : url.pathname.slice(1)) });
	});
	const connected = Promise.withResolvers<GuiChannel>();
	await page.routeWebSocket(`${origin.replace("http:", "ws:")}/api/events*`, (socket) => {
		const channel = new GuiChannel((delivery) => socket.send(JSON.stringify(delivery)));
		socket.onMessage((message) => {
			const control = JSON.parse(String(message)) as GuiControl;
			if (control.kind === "ack") channel.acknowledge(control.id);
		});
		socket.onClose(() => channel.close());
		const events: GuiFrameEvent[] = [
			{ type: "client", id: "fixture", serverId: "fixture-server" },
			{ type: "selected", session: snapshot ? { id: snapshot.sessionId, cwd: snapshot.cwd, path: `${snapshot.sessionId}.jsonl` } : null },
		];
		if (snapshot) events.push({ type: "workspaceRoot", path: snapshot.cwd }, { type: "snapshot", value: snapshot });
		events.push({ type: "sessions", value: [] });
		for (const event of events) channel.accept(event);
		connected.resolve(channel);
	});
	await page.goto(origin);
	return connected.promise;
}
