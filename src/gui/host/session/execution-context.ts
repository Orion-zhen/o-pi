import { AsyncLocalStorage } from "node:async_hooks";
import type { GuiHostEvent } from "../../shared/protocol/events.ts";
import { GuiDialogs } from "./dialogs.ts";
import { GuiPayloads } from "../../shared/projection/payloads.ts";
import { GuiSubagentRuns } from "../projection/subagent-runs.ts";
import { GuiReports } from "../projection/reports.ts";
import { InteractionLifetime } from "../../../harness/runtime/interactive/session.ts";
import { GuiModelServices } from "./model-services.ts";
import type { SessionClient } from "./execution.ts";
import type { AutoTitleState } from "../../../harness/session/auto-title/session.ts";

/** 启动和执行共用交互通道，审批与取消不等待 SDK 就绪。 */
export class GuiExecutionContext {
	readonly origin = new AsyncLocalStorage<SessionClient>();
	readonly lifetime = new InteractionLifetime(() => this.dialogs.cancel());
	readonly payloads = new GuiPayloads();
	readonly subagents: GuiSubagentRuns;
	readonly modelServices = new GuiModelServices();
	titleGeneration: AutoTitleState;
	tail = () => 0;
	publish: () => void;
	readonly reports = new GuiReports(
		(event) => this.emit(event),
		(error) => this.dialogs.notify(`会话信息读取失败: ${error instanceof Error ? error.message : String(error)}`, "error"),
	);
	readonly dialogs = new GuiDialogs((event) => {
		this.emit(event);
		this.changed();
	}, () => this.tail(), {
		get: () => this.origin.getStore()?.readDraft() ?? "",
		set: (text) => {
			this.origin.getStore()?.writeDraft(text);
			this.emit({ type: "editor", sessionId: this.id, text, mode: "replace" });
		},
	});

	constructor(readonly id: string, sessionStorageKey: () => string, private receive: (event: GuiHostEvent) => void, readonly changed: () => void,
		readonly refreshSessions: () => void, readonly submitted: () => void) {
		this.publish = changed;
		this.subagents = new GuiSubagentRuns(sessionStorageKey, this.payloads);
	}

	emit(event: GuiHostEvent): void {
		if (["panel", "sessionTab", "editor", "download", "auth", "close"].includes(event.type)) {
			this.origin.getStore()?.emit(event);
			return;
		}
		this.receive(event);
	}
}
