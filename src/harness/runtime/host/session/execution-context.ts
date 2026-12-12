import { AsyncLocalStorage } from "node:async_hooks";
import { InteractionLifetime, type InteractivePresentation } from "../../interactive/session.ts";
import { serializeSessionBranch } from "../../../session/history/export.ts";
import type { SessionManager } from "../../../session/history/manager.ts";
import type { AutoTitleState } from "../../../session/auto-title/session.ts";
import type { HostEvent } from "../../presentation/protocol/events.ts";
import { MessagePayloads } from "../../presentation/projection/payloads.ts";
import type { AppClient } from "../client.ts";
import { SubagentRuns } from "../projection/subagent-runs.ts";
import type { HostSession } from "./session.ts";
import { SessionDialogs } from "./dialogs.ts";
import { ModelServices } from "./model-services.ts";
import { loginPresentation } from "./login.ts";

export type SessionListener = (event: HostEvent) => void;

/** 启动和执行共用交互通道，审批与取消不等待 SDK 就绪。 */
export class ExecutionContext {
	readonly origin = new AsyncLocalStorage<AppClient | undefined>();
	readonly lifetime = new InteractionLifetime(() => this.dialogs.cancel());
	readonly payloads = new MessagePayloads();
	readonly subagents: SubagentRuns;
	readonly modelServices = new ModelServices();
	titleGeneration: AutoTitleState;
	tail = () => this.manager.buildSessionProjection().messages.length;
	publish = () => this.owner.changed();
	readonly dialogs = new SessionDialogs(event => {
		this.owner.emit(event);
		this.owner.changed();
	}, () => this.tail());

	constructor(readonly owner: HostSession, readonly manager: SessionManager) {
		this.subagents = new SubagentRuns(owner.sessionStorageKey, this.payloads);
	}

	/** 交互只送达发起方。下载和带会话标识的编辑即使切换页面也要交付。 */
	private send = (event: HostEvent) => {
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
			export: async ({ sessionManager, sessionId, state }, format) => {
				if (format === "jsonl") send({ type: "download", name: `${sessionId}.jsonl`, mimeType: "application/x-ndjson", content: serializeSessionBranch(sessionManager) });
				else {
					const exportHtml = this.origin.getStore()?.host.exportHtml;
					if (!exportHtml) throw new Error("当前界面仅支持 /export jsonl。");
					send({ type: "download", name: `${sessionId}.html`, mimeType: "text/html", content: await exportHtml(sessionManager, state) });
				}
			},
			show(view) {
				switch (view.kind) {
					case "tree": case "stats": case "telemetry": return send({ type: "sessionTab", tab: view.kind });
					case "quit": return send({ type: "close" });
					case "mcp": return send({ type: "panel", panel: { kind: "settings", category: "mcp" } });
					case "model": case "system": case "lastReply": return send({ type: "panel", panel: view });
					default: return send({ type: "panel", panel: { kind: view.kind } });
				}
			},
		};
	}
}
