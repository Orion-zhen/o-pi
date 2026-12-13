import type { InteractionHandlers } from "../interaction/interactive-session.ts";
import { serializeSessionBranch } from "../../harness/session/history/export.ts";
import type { HostEvent } from "../../protocol/events.ts";
import type { SubagentRuns } from "../updates/subagent-runs.ts";
import type { HostSession } from "./host-session.ts";
import type { SessionDialogs } from "./dialogs.ts";
import { loginHandlers } from "./login.ts";

/** 交互只送达发起方。下载和带会话标识的编辑即使切换页面也要交付。 */
export function sessionHandlers(owner: HostSession, dialogs: SessionDialogs, subagents: SubagentRuns): InteractionHandlers {
	function send(event: HostEvent) {
		const client = owner.requestingClient;
		if (!client || client.closed) return;
		if (event.type === "download" || event.type === "editor" || client.selected === owner) client.emit(event);
	}

	return {
		ui: dialogs.context(),
		auth: loginHandlers(dialogs, event => event.type === "feedback" ? owner.emit(event) : send(event)),
		approval: (...args) => dialogs.approve(...args),
		observeSubagent: subagents.observe,
		title: { changed: state => { owner.titleGeneration = state; owner.publishSnapshot(); } },
		changed: () => owner.publishSnapshot(),
		resourceWarnings: warnings => dialogs.resourceWarnings(warnings),
		attention: owner.attention,
		usage: value => send({ type: "panel", panel: { kind: "usage", value } }),
		editor: (text, mode) => send({ type: "editor", sessionId: owner.id, text, mode }),
		export: async ({ sessionManager, sessionId, state }, format) => {
			if (format === "jsonl") send({ type: "download", name: `${sessionId}.jsonl`, mimeType: "application/x-ndjson", content: serializeSessionBranch(sessionManager) });
			else {
				const exportHtml = owner.requestingClient?.host.exportHtml;
				if (!exportHtml) throw new Error("当前界面仅支持 /export jsonl。");
				send({ type: "download", name: `${sessionId}.html`, mimeType: "text/html", content: await exportHtml(sessionManager, state) });
			}
		},
		show(view) {
			switch (view.kind) {
				case "tree": case "stats": case "telemetry": return send({ type: "sessionTab", tab: view.kind });
				case "quit": return send({ type: "close" });
				case "mcp": return send({ type: "panel", panel: { kind: "settings", category: "mcp" } });
				default: return send({ type: "panel", panel: view });
			}
		},
	};
}
