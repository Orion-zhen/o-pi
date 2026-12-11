import type { BashResult } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/bash-executor.js";
import type { BashExecutionMessage } from "../../session/messages.ts";
import type { WorkspaceSession } from "./workspace-session.ts";

export class SessionShell {
	constructor(private session: WorkspaceSession) {}

	private readonly bashAbortControllers = new Set<AbortController>();
	private pendingBashMessages: BashExecutionMessage[] = [];
	async executeBash(
		command: string,
		onChunk?: (chunk: string) => void,
		options?: { excludeFromContext?: boolean; id?: string },
	): Promise<BashResult> {
		const abortController = new AbortController();
		this.bashAbortControllers.add(abortController);

		const prefix = this.session.settingsManager.getShellCommandPrefix();
		const shellPath = this.session.settingsManager.getShellPath();
		const resolvedCommand = prefix ? `${prefix}\n${command}` : command;

		try {
			const { executeBashWithOperations } = await import("../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/bash-executor.js");
			const result = await executeBashWithOperations(
				resolvedCommand,
				this.session.sessionManager.getCwd(),
				this.session.tools.userBash(shellPath),
				{
					onChunk: (delta) => {
						onChunk?.(delta);
						this.session.emit({ type: "bash_execution_update", ...(options?.id !== undefined && { id: options.id }), delta });
					},
					signal: abortController.signal,
				},
			);

			this.recordBashResult(command, result, options);
			return result;
		} finally {
			this.bashAbortControllers.delete(abortController);
		}
	}

	recordBashResult(command: string, result: BashResult, options?: { excludeFromContext?: boolean }): void {
		const bashMessage: BashExecutionMessage = {
			role: "bashExecution",
			command,
			output: result.output,
			exitCode: result.exitCode,
			cancelled: result.cancelled,
			truncated: result.truncated,
			...(result.fullOutputPath !== undefined && { fullOutputPath: result.fullOutputPath }),
			...(result.fullOutputError === undefined ? {} : { fullOutputError: result.fullOutputError }),
			timestamp: Date.now(),
			...(options?.excludeFromContext !== undefined && { excludeFromContext: options?.excludeFromContext }),
		};

		if (this.session.isStreaming) {
			this.pendingBashMessages.push(bashMessage);
		} else {
			this.session.sessionManager.appendMessage(bashMessage);
			this.session.recovery.refreshFinalizedContext();
		}
	}

	abortBash(): void {
		for (const abortController of [...this.bashAbortControllers]) {
			abortController.abort();
		}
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
		this.session.recovery.refreshFinalizedContext();
	}
}
