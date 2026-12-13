import type { BashExecutionMessage } from "../history/messages.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export class SessionShell {
	constructor(private session: WorkspaceSession) {}

	private readonly bashAbortControllers = new Set<AbortController>();
	private pendingBashMessages: BashExecutionMessage[] = [];

	async executeBash(command: string, excludeFromContext: boolean): Promise<void> {
		const abortController = new AbortController();
		this.bashAbortControllers.add(abortController);

		try {
			this.session.emit({ type: "bash_execution_start", command });
			const result = await this.session.tools.runUserBash(command, abortController.signal, delta => {
				this.session.emit({ type: "bash_execution_update", delta });
			});

			const message: BashExecutionMessage = { role: "bashExecution", command, ...result, timestamp: Date.now(), excludeFromContext };
			if (this.session.isStreaming) {
				this.pendingBashMessages.push(message);
				return;
			}
			this.session.sessionManager.appendMessage(message);
			this.session.refreshContext();
		} finally {
			this.bashAbortControllers.delete(abortController);
			this.session.emit({ type: "bash_execution_end" });
		}
	}

	abortBash(): void {
		for (const controller of this.bashAbortControllers) controller.abort();
	}

	get isBashRunning(): boolean {
		return this.bashAbortControllers.size > 0;
	}

	flushPendingBashMessages(): void {
		if (this.pendingBashMessages.length === 0) return;

		for (const bashMessage of this.pendingBashMessages) {
			this.session.sessionManager.appendMessage(bashMessage);
		}
		this.pendingBashMessages = [];
		this.session.refreshContext();
	}
}
