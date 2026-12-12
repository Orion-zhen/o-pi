import { AsyncLocalStorage } from "node:async_hooks";
import { InteractionLifetime, type InteractivePresentation } from "../../../harness/runtime/interactive/session.ts";
import { serializeSessionBranch } from "../../../harness/session/history/export.ts";
import type { SessionManager } from "../../../harness/session/history/manager.ts";
import type { AutoTitleState } from "../../../harness/session/auto-title/session.ts";
import type { GuiHostEvent } from "../../shared/protocol/events.ts";
import { GuiPayloads } from "../../shared/projection/payloads.ts";
import type { GuiClient } from "../client.ts";
import { GuiSubagentRuns } from "../projection/subagent-runs.ts";
import type { GuiSession } from "./session.ts";
import { GuiDialogs } from "./dialogs.ts";
import { GuiModelServices } from "./model-services.ts";
import { loginPresentation } from "./login.ts";
import { exportHtml } from "./html.ts";

export type SessionListener = (event: GuiHostEvent) => void;

/** 启动和执行共用交互通道，审批与取消不等待 SDK 就绪。 */
export class GuiExecutionContext {
	readonly origin = new AsyncLocalStorage<GuiClient | undefined>();
	readonly lifetime = new InteractionLifetime(() => this.dialogs.cancel());
	readonly payloads = new GuiPayloads();
	readonly subagents: GuiSubagentRuns;
	readonly modelServices = new GuiModelServices();
	titleGeneration: AutoTitleState;
	tail = () => this.manager.buildSessionProjection().messages.length;
	publish = () => this.owner.changed();
	readonly dialogs = new GuiDialogs(event => {
		this.owner.emit(event);
		this.owner.changed();
	}, () => this.tail());

	constructor(readonly owner: GuiSession, readonly manager: SessionManager) {
		this.subagents = new GuiSubagentRuns(owner.sessionStorageKey, this.payloads);
	}

	/** 交互只送达发起方。下载和带会话标识的编辑即使切换页面也要交付。 */
	private send = (event: GuiHostEvent) => {
		const client = this.origin.getStore();
		if (!client || client.closed) return;
		if (event.type === "download" || event.type === "editor" || client.selected === this.owner) client.emit(event);
	};

	presentation(): InteractivePresentation {
		const { dialogs, owner, send } = this;
		return {
			ui: dialogs.context(),
			auth: loginPresentation(dialogs, event => event.type === "feedback" ? owner.emit(event) : send(event)),
			approval: (...args) => dialogs.approve(...args),
			observeSubagent: this.subagents.observe,
			title: { changed: state => { this.titleGeneration = state; this.publish(); } },
			changed: () => this.publish(),
			onModels: config => this.modelServices.bind(config),
			resourceWarnings: warnings => dialogs.resourceWarnings(warnings),
			attention: owner.attention,
			usage: value => send({ type: "panel", panel: { kind: "usage", value } }),
			editor: (text, mode) => send({ type: "editor", sessionId: owner.id, text, mode }),
			async export({ sessionManager, sessionId, state }, format) {
				if (format === "jsonl") send({ type: "download", name: `${sessionId}.jsonl`, mimeType: "application/x-ndjson", content: serializeSessionBranch(sessionManager) });
				else send({ type: "download", name: `${sessionId}.html`, mimeType: "text/html", content: await exportHtml(sessionManager, state) });
			},
			show(view) {
				switch (view.kind) {
					case "tree": case "stats": case "telemetry": return send({ type: "sessionTab", tab: view.kind });
					case "quit": return send({ type: "close" });
					case "mcp": return send({ type: "panel", panel: { kind: "settings", category: "mcp" } });
					case "system": case "lastReply": return send({ type: "panel", panel: view });
					default: return send({ type: "panel", panel: { kind: view.kind } });
				}
			},
		};
	}
}
