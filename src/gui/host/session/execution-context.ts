import { AsyncLocalStorage } from "node:async_hooks";
import type { GuiHostEvent } from "../../shared/protocol/events.ts";
import { GuiDialogs } from "./dialogs.ts";
import { GuiPayloads } from "../../shared/projection/payloads.ts";
import { GuiSubagentRuns } from "../projection/subagent-runs.ts";
import { InteractionLifetime } from "../../../harness/runtime/interactive/session.ts";
import type { SessionManager } from "../../../harness/session/history/manager.ts";
import { GuiModelServices } from "./model-services.ts";
import type { AutoTitleState } from "../../../harness/session/auto-title/session.ts";

export type SessionClient = (event: GuiHostEvent) => void;

/** 启动和执行共用交互通道，审批与取消不等待 SDK 就绪。 */
export class GuiExecutionContext {
	readonly id: string;
	readonly origin = new AsyncLocalStorage<SessionClient>();
	readonly lifetime = new InteractionLifetime(() => this.dialogs.cancel());
	readonly payloads = new GuiPayloads();
	readonly subagents: GuiSubagentRuns;
	readonly modelServices = new GuiModelServices();
	titleGeneration: AutoTitleState;
	tail = () => this.manager.buildSessionProjection().messages.length;
	publish: () => void;
	readonly dialogs = new GuiDialogs((event) => {
		this.emit(event);
		this.changed();
	}, () => this.tail());

	constructor(readonly manager: SessionManager, sessionStorageKey: () => string, private receive: SessionClient, readonly changed: () => void,
		readonly refreshSessions: () => void, readonly submitted: () => void) {
		this.id = manager.getSessionId();
		this.publish = changed;
		this.subagents = new GuiSubagentRuns(sessionStorageKey, this.payloads);
	}

	emit(event: GuiHostEvent): void {
		if (["panel", "sessionTab", "editor", "download", "auth", "close"].includes(event.type)) {
			this.origin.getStore()?.(event);
			return;
		}
		this.receive(event);
	}
}
