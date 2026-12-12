import { formatRemoteLocation } from "../../../harness/workspace/remote/connections/target.ts";
import type { SessionManager } from "../../../harness/session/history/manager.ts";
import { InteractiveSession, type InteractiveOptions } from "../../../harness/runtime/interactive/session.ts";
import { observeUsageNotices } from "../../../harness/runtime/interactive/usage-notices.ts";
import { InvalidCommandArgument, type Navigation } from "../../../harness/runtime/interactive/commands.ts";
import { sessionStats } from "../../../harness/observability/stats/collector.ts";
import { createLiveTelemetryReport } from "../../../harness/observability/telemetry/report/live.ts";
import type { GuiActionResult, SessionAction } from "../../shared/protocol/actions.ts";
import type { GuiHostEvent } from "../../shared/protocol/events.ts";
import type { SessionQuery, GuiQueryResults } from "../../shared/protocol/queries.ts";
import type { GuiSnapshot } from "../../shared/protocol/state.ts";
import type { GuiExecutionContext } from "./execution-context.ts";
import { guiPresentation } from "./runtime.ts";
import { sessionStatus } from "../projection/snapshot.ts";
import { GuiTranscript } from "../projection/transcript.ts";
import { localWorktree, type Worktree } from "../workspace/worktree.ts";

type NavigationResult = Promise<{ cancelled: boolean }>;
export interface SessionClient {
	newSession(options?: { parentSession?: string; setup?(manager: SessionManager): Promise<void>; withSession?: WithSession }): NavigationResult;
	fork(id: string, options?: { position?: "before" | "at"; withSession?: WithSession }): NavigationResult;
	switchSession(file: string, options?: { withSession?: WithSession }): NavigationResult;
	emit(event: GuiHostEvent): void;
	readDraft(): string;
	writeDraft(text: string): void;
}
export type WithSession = (ctx: Pick<SessionClient, "switchSession"> & { sessionManager: SessionManager; ui: ReturnType<GuiExecutionContext["dialogs"]["context"]> }) => Promise<void>;
type ExecutionResult<A extends SessionAction = SessionAction> = A extends { action: "prompt" } ? Navigation | void : GuiActionResult<A>;
type Listener = (event: GuiHostEvent) => void;

/** 将一个交互会话投影给多个客户端。 */
export class GuiExecution {
	private observed = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private transcript: GuiTranscript;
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

	static create(context: GuiExecutionContext, manager: SessionManager, client: SessionClient | undefined, options: InteractiveOptions) {
		const initialize = async () => {
			context.tail = () => manager.buildSessionProjection().messages.length;
			const interactive = await InteractiveSession.open(manager, options, guiPresentation(context));
			try { return new GuiExecution(interactive, context); }
			catch (error) { await interactive.dispose(); throw error; }
		};
		return client ? context.origin.run(client, initialize) : initialize();
	}

	private constructor(readonly interactive: InteractiveSession, private context: GuiExecutionContext) {
		const { session, workspace, telemetry, cwd } = this.runtime;
		const { remote } = interactive;
		this.tree = remote ?? localWorktree(cwd);
		this.transcript = new GuiTranscript(session.sessionManager, context.payloads);
		context.reports.bindTelemetry(() => createLiveTelemetryReport(telemetry.snapshot()));
		context.reports.bindStats(() => sessionStats(session, workspace));
		context.tail = () => session.messages.length + (session.state.streamingMessage ? 1 : 0);
		context.publish = () => this.publish();
		if (remote) void remote.closed.then(() => {
			if (this.disposed) return;
			this.dialogs.notify(`${remote.label} 已断开。重试命令或写入前，请先检查远端结果。`, "error");
			this.schedule();
		});
		observeUsageNotices(session, message => this.emit({ type: "feedback", message, tone: "info" }));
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
			if (event.type === "cache_warming_changed") return this.context.reports.refreshStats();
			if (event.type === "message_start" && event.message.role === "user") this.context.submitted();
			if (event.type === "tool_execution_end") this.dialogs.finishSudo(event.toolCallId);
			if (event.type === "message_start" || event.type === "message_end" || event.type === "message_update"
				|| event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_end") {
				const appendOnly = this.transcript.accept(event);
				if (appendOnly !== undefined) {
					if (this.observed) this.emit(this.transcript.streamEvent(appendOnly));
					return;
				}
			}
			if (event.type === "agent_end" || event.type === "session_info_changed") this.context.refreshSessions();
			this.schedule();
		});
		context.refreshSessions();
	}

	emit(event: GuiHostEvent): void { this.context.emit(event); }
	observe(value: boolean): void {
		if (value === this.observed) return;
		this.observed = value;
		if (value) this.scheduleReports(); else this.context.reports.invalidate();
	}

	replay(listener: Listener): void {
		listener({ type: "dialogs", value: this.dialogs.list() });
		listener({ type: "notices", value: [...this.dialogs.notices] });
		listener({ type: "snapshot", value: this.snapshot() });
		this.context.reports.replay(listener);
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
			commandRunning: interactive.input.running,
			history: interactive.input.history, bashCommand: this.bashCommand, bashOutput: this.bashOutput,
		};
	}
	private schedule(): void {
		if (!this.timer && !this.disposed) this.timer = setTimeout(() => { this.timer = undefined; this.publish(); }, 0);
	}
	private scheduleReports(): void {
		if (!this.disposed && !this.interactive.isChanging && this.observed)
			this.context.reports.schedule(this.runtime.session, this.transcript.liveToolCount);
	}
	publish(): void {
		if (this.disposed) return;
		if (this.interactive.isChanging) this.context.reports.invalidate();
		this.context.changed();
		if (this.observed) {
			this.emit({ type: "snapshot", value: this.snapshot() });
			this.scheduleReports();
		}
	}

	refreshModelCatalog() { return this.interactive.dispatch({ action: "refreshModelCatalog" }); }

	withSession(client: SessionClient, callback: WithSession): Promise<void> {
		return this.interactive.track(this.context.origin.run(client, () => callback({
			sessionManager: this.runtime.session.sessionManager, ui: this.dialogs.context(), switchSession: client.switchSession,
		})));
	}

	generateTitle(client: SessionClient) {
		return this.context.origin.run(client, () => this.interactive.generateTitle());
	}

	dispatch<A extends SessionAction>(action: A, client: SessionClient): Promise<ExecutionResult<A>>;
	async dispatch(action: SessionAction, client: SessionClient): Promise<ExecutionResult> {
		if (action.action === "clearNotices") return this.dialogs.clearNotices(action.ids);
		try { return await this.context.origin.run(client, () => this.interactive.dispatch(action)); }
		catch (error) {
			if (error instanceof InvalidCommandArgument) throw new Error("无效 GUI 操作参数。");
			throw error;
		} finally {
			if (action.action === "prompt") this.context.refreshSessions();
			this.context.changed();
		}
	}

	query<Q extends SessionQuery>(query: Q): Promise<GuiQueryResults[Q["query"]]>;
	query(query: SessionQuery): Promise<GuiQueryResults[SessionQuery["query"]]> {
		if (this.disposed) return Promise.reject(new Error("会话实例已释放。"));
		return this.interactive.track(this.readQuery(query));
	}
	private async readQuery(query: SessionQuery): Promise<GuiQueryResults[SessionQuery["query"]]> {
		if (query.query === "subagentTranscript") return this.context.subagents.read(query.runId, query.offset);
		if (query.query === "image") return this.context.payloads.image(query.id);
		if (query.query === "toolOutput") return this.context.payloads.toolOutput(query.id);
		this.interactive.assertAvailable();
		switch (query.query) {
			case "modelServiceCatalog": return this.context.modelServices.read(this.runtime.services.modelRuntime, query.provider, this.interactive.commandSignal);
			case "complete": return this.interactive.complete(query.text);
			case "settingsFile": return this.interactive.settingsFile();
		}
	}

	async dispose(): Promise<void> {
		if (this.disposed) return;
		this.disposed = true;
		clearTimeout(this.timer);
		await Promise.all([this.context.reports.dispose(), this.interactive.dispose()]);
	}
}
