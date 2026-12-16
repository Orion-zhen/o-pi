import type { ReportKind } from "../../protocol/actions.ts";
import type { InteractiveSession } from "../interaction/interactive-session.ts";
import { observeUsageNotices } from "../interaction/usage-notices.ts";
import type { SessionSnapshot } from "../../protocol/session-snapshot.ts";
import type { AttachmentStore } from "../history/attachment-store.ts";
import type { HostSession, SessionListener } from "../sessions/host-session.ts";
import type { SessionDialogs } from "../sessions/dialogs.ts";
import { SessionReports } from "./reports.ts";
import { sessionStatus } from "./session-status.ts";
import { SessionTranscript } from "./transcript.ts";

/** 只订阅已就绪的会话，合并快照更新，流式正文直接推送。 */
export function subscribeSession(owner: HostSession, interactive: InteractiveSession, dialogs: SessionDialogs, payloads: AttachmentStore) {
	const { runtime, remote } = interactive;
	const { session } = runtime;
	const transcript = new SessionTranscript(session.sessionManager, payloads, session.modelRuntime);
	const reports = new SessionReports(runtime, owner.emit,
		error => dialogs.notify(`会话信息读取失败: ${error instanceof Error ? error.message : String(error)}`, "error"));
	let timer: ReturnType<typeof setTimeout> | undefined;
	let bashCommand: string | null = null;
	let bashOutput = "";
	let disposed = false;

	if (remote) void remote.closed.then(() => {
		if (disposed) return;
		dialogs.notify(`${remote.label} 已断开。重试命令或写入前，请先检查远端结果。`, "error");
		schedule();
	});
	const stopNotices = observeUsageNotices(session, message => owner.emit({ type: "feedback", message, tone: "info" }));
	const unsubscribe = session.subscribe(event => {
		if (event.type === "bash_execution_start") {
			bashCommand = event.command;
			owner.submitted();
		}
		if (event.type === "bash_execution_update") bashOutput = (bashOutput + event.delta).slice(-64_000);
		if (event.type === "bash_execution_end") {
			bashCommand = null;
			bashOutput = "";
			owner.refreshHistory();
		}
		if (event.type === "cache_warming_changed") return reports.refreshStats(true);
		if (event.type === "message_start" && event.message.role === "user") owner.submitted();
		if (event.type === "tool_execution_end") dialogs.finishSudo(event.toolCallId);
		const appendOnly = transcript.accept(event);
		if (appendOnly !== undefined) {
			if (owner.observed) owner.emit(transcript.streamEvent(appendOnly));
			return;
		}
		if (event.type === "agent_end" || event.type === "session_info_changed") owner.refreshHistory();
		schedule();
	});
	owner.refreshHistory();

	function snapshot(): SessionSnapshot {
		return {
			...sessionStatus(runtime.session), ...transcript.snapshot(), ...interactive.tools, cwd: owner.cwd,
			homeDirectory: runtime.workspace.site.homeDirectory, commands: interactive.commands, running: interactive.running,
			titleGeneration: owner.titleGeneration ?? null,
			scopedModels: interactive.models.ids,
			modelScopeChanged: interactive.models.hasDefaultChanges(),
			modelServicesRevision: interactive.modelServices.revision,
			remoteDisconnected: remote?.disconnected() === true, canSubmit: interactive.canSubmit,
			canChangeSession: interactive.canChange,
			inputHistory: interactive.input.history, bashCommand, bashOutput,
		};
	}

	function schedule() {
		if (!timer && !disposed) timer = setTimeout(() => { timer = undefined; owner.publishSnapshot(); }, 0);
	}

	let changing: boolean | undefined;
	function updateReports() {
		changing = interactive.isChanging;
		reports.setSubscriptions(changing ? undefined : owner.reportKinds);
	}

	function publish() {
		if (disposed) return;
		if (owner.observed) owner.emit({ type: "snapshot", value: snapshot() });
		if (changing !== interactive.isChanging) updateReports();
		else reports.refreshStats();
	}

	return {
		publish, updateReports, reports,
		replay(listener: SessionListener, report: ReportKind | undefined) {
			listener({ type: "snapshot", value: snapshot() });
			reports.replay(listener, report);
		},
		dispose() {
			disposed = true;
			clearTimeout(timer);
			unsubscribe();
			stopNotices();
			return reports.dispose();
		},
	};
}
