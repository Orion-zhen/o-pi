import { formatRemoteLocation } from "../../../harness/workspace/remote/connections/target.ts";
import { InteractiveSession, type InteractiveOptions, type OperationResult } from "../../../harness/runtime/interactive/session.ts";
import { observeUsageNotices } from "../../../harness/runtime/interactive/usage-notices.ts";
import { InvalidCommandArgument } from "../../../harness/runtime/interactive/commands.ts";
import type { SessionOperation } from "../../../harness/runtime/interactive/actions.ts";
import { GuiReports } from "../projection/reports.ts";
import type { SessionQuery, GuiQueryResults } from "../../shared/protocol/queries.ts";
import type { GuiSnapshot } from "../../shared/protocol/state.ts";
import type { GuiExecutionContext, SessionClient } from "./execution-context.ts";
import { guiPresentation } from "./runtime.ts";
import { sessionStatus } from "../projection/snapshot.ts";
import { GuiTranscript } from "../projection/transcript.ts";
import { localWorktree, type Worktree } from "../workspace/worktree.ts";

type ExecutionQuery = Extract<SessionQuery, { query: "modelServiceCatalog" | "complete" | "settingsFile" }>;

/** 将一个交互会话投影给多个客户端。 */
export class GuiExecution {
	private observed = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private transcript: GuiTranscript;
	private reports: GuiReports;
	private bashCommand: string | null = null;
	private bashOutput = "";
	private disposed = false;
	readonly tree: Worktree;
	get runtime() { return this.interactive.runtime; }
	get remote() { return this.interactive.remote; }
	get dialogs() { return this.context.dialogs; }
	get titleGeneration() { return this.context.titleGeneration; }
	get canRelease() { return this.interactive.canRelease && this.dialogs.list().length === 0; }
	get running() { return !this.interactive.idle; }

	static create(context: GuiExecutionContext, client: SessionClient | undefined, options: InteractiveOptions) {
		const initialize = async () => {
			const interactive = await InteractiveSession.open(context.manager, options, guiPresentation(context));
			try { return new GuiExecution(interactive, context); }
			catch (error) { await interactive.dispose(); throw error; }
		};
		return client ? context.origin.run(client, initialize) : initialize();
	}

	private constructor(readonly interactive: InteractiveSession, readonly context: GuiExecutionContext) {
		const { session, cwd } = this.runtime;
		const { remote } = interactive;
		this.tree = remote ?? localWorktree(cwd);
		this.transcript = new GuiTranscript(session.sessionManager, context.payloads);
		this.reports = new GuiReports(this.runtime, event => context.emit(event),
			error => this.dialogs.notify(`会话信息读取失败: ${error instanceof Error ? error.message : String(error)}`, "error"));
		context.tail = () => session.messages.length + (session.state.streamingMessage ? 1 : 0);
		context.publish = () => this.publish();
		if (remote) void remote.closed.then(() => {
			if (this.disposed) return;
			this.dialogs.notify(`${remote.label} 已断开。重试命令或写入前，请先检查远端结果。`, "error");
			this.schedule();
		});
		observeUsageNotices(session, message => context.emit({ type: "feedback", message, tone: "info" }));
		session.subscribe(event => {
			if (event.type === "bash_execution_start") {
				this.bashCommand = event.command;
				context.submitted();
			}
			if (event.type === "bash_execution_update") this.bashOutput = (this.bashOutput + event.delta).slice(-64_000);
			if (event.type === "bash_execution_end") {
				this.bashCommand = null;
				this.bashOutput = "";
				context.refreshSessions();
			}
			if (event.type === "cache_warming_changed") return this.reports.refreshStats();
			if (event.type === "message_start" && event.message.role === "user") this.context.submitted();
			if (event.type === "tool_execution_end") this.dialogs.finishSudo(event.toolCallId);
			if (event.type === "message_start" || event.type === "message_end" || event.type === "message_update"
				|| event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end") {
				const appendOnly = this.transcript.accept(event);
				if (appendOnly !== undefined) {
					if (this.observed) context.emit(this.transcript.streamEvent(appendOnly));
					return;
				}
			}
			if (event.type === "agent_end" || event.type === "session_info_changed") this.context.refreshSessions();
			this.schedule();
		});
		context.refreshSessions();
	}

	observe(value: boolean): void {
		if (value === this.observed) return;
		this.observed = value;
		if (value) this.scheduleReports(); else this.reports.invalidate();
	}

	replay(listener: SessionClient): void {
		listener({ type: "snapshot", value: this.snapshot() });
		this.reports.replay(listener);
	}

	private snapshot(): GuiSnapshot {
		const { interactive, runtime } = this;
		return {
			...sessionStatus(runtime), ...this.transcript.snapshot(), ...interactive.tools, cwd: this.remote ? formatRemoteLocation(this.remote.target) : runtime.cwd,
			homeDirectory: this.tree.homeDirectory, commands: interactive.commands, running: interactive.running,
			titleGeneration: this.titleGeneration ?? null,
			scopedModels: interactive.models.ids,
			modelScopeChanged: interactive.models.hasDefaultChanges(),
			modelServicesRevision: this.context.modelServices.revision,
			remoteDisconnected: this.remote?.disconnected() === true, canSubmit: interactive.canSubmit,
			canChangeSession: interactive.canChange,
			history: interactive.input.history, bashCommand: this.bashCommand, bashOutput: this.bashOutput,
		};
	}
	private schedule(): void {
		if (!this.timer && !this.disposed) this.timer = setTimeout(() => { this.timer = undefined; this.publish(); }, 0);
	}
	private scheduleReports(): void {
		if (!this.disposed && !this.interactive.isChanging && this.observed)
			this.reports.schedule(this.transcript.liveToolCount);
	}
	publish(): void {
		if (this.disposed) return;
		if (this.interactive.isChanging) this.reports.invalidate();
		this.context.changed();
		if (this.observed) {
			this.context.emit({ type: "snapshot", value: this.snapshot() });
			this.scheduleReports();
		}
	}

	refreshModelCatalog() { return this.interactive.dispatch({ action: "refreshModelCatalog" }); }

	async dispatch<A extends SessionOperation>(action: A): Promise<OperationResult<A>> {
		try { return await this.interactive.dispatch(action); }
		catch (error) {
			if (error instanceof InvalidCommandArgument) throw new Error("无效 GUI 操作参数。");
			throw error;
		} finally {
			if (action.action === "prompt") this.context.refreshSessions();
			this.context.changed();
		}
	}

	query(query: ExecutionQuery): Promise<GuiQueryResults[ExecutionQuery["query"]]> {
		this.interactive.assertAvailable();
		switch (query.query) {
			case "modelServiceCatalog":
				return this.interactive.track(this.context.modelServices.read(this.runtime.services.modelRuntime, query.provider, this.interactive.commandSignal));
			case "complete": return this.interactive.track(this.interactive.complete(query.text));
			case "settingsFile": return this.interactive.track(this.interactive.settingsFile());
		}
	}

	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		clearTimeout(this.timer);
		await Promise.all([this.reports.dispose(), this.interactive.dispose()]);
	}
}
