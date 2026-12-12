import { normalizePath } from "../../platform/storage/agent-paths.ts";
import { loadShellToolsConfig } from "../../tools/shell/runtime/config.ts";
import { executeUserBash, type BashResult } from "../../tools/shell/user-bash.ts";
import type { BashExecutionMessage } from "../history/messages.ts";
import type { WorkspaceSession } from "../workspace-session.ts";

export class SessionShell {
	constructor(private session: WorkspaceSession) {}

	private readonly bashAbortControllers = new Set<AbortController>();
	private pendingBashMessages: BashExecutionMessage[] = [];
	async executeBash(
		command: string,
		options?: { excludeFromContext?: boolean },
	): Promise<BashResult> {
		const abortController = new AbortController();
		this.bashAbortControllers.add(abortController);

		try {
			const { shell_path: shellPath, shell_command_prefix: prefix } = await loadShellToolsConfig();
			const resolvedCommand = prefix ? `${prefix}\n${command}` : command;
			this.session.emit({ type: "bash_execution_start", command });
			const result = await executeUserBash(
				resolvedCommand,
				this.session.sessionManager.getCwd(),
				this.session.tools.userBash(shellPath ? normalizePath(shellPath) : undefined),
				{
					onChunk: delta => this.session.emit({ type: "bash_execution_update", delta }),
					signal: abortController.signal,
				},
			);

			this.recordBashResult(command, result, options);
			return result;
		} finally {
			this.bashAbortControllers.delete(abortController);
			this.session.emit({ type: "bash_execution_end" });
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
