import { CODEX_SPEED_ENTRY, supportsCodexSpeed } from "../../models/codex-speed/state.ts";
import { prepareRemoteSessionDir } from "../../workspace/remote/session-state/directory.ts";
import { openWorkspaceSession } from "../open-session.ts";
import { connectWorkspace } from "../workspace-bindings/connect.ts";
import { SessionManager } from "../../session/history/manager.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import type { RemoteWorkspace } from "../../workspace/remote/workspace.ts";
import { takeChildTask, type ParentApproval } from "../../tools/subagent/process/channel.ts";
import { childEvent, type ChildFrame, type ChildTask } from "../../tools/subagent/process/protocol.ts";

const ui = {
	notify(message: string) { console.error(message); },
	async select() { return undefined; },
	async input() { return undefined; },
};

function send(frame: ChildFrame) {
	process.stdout.write(JSON.stringify(frame) + "\n");
}

async function runTask(task: ChildTask, approve: ParentApproval, remote: RemoteWorkspace | undefined, signal: AbortSignal, pause: AbortSignal) {
	const cwd = remote ? await prepareRemoteSessionDir(getAgentDir(), remote.target) : process.cwd();
	if (pause.aborted) return send({ type: "paused" });
	// 远端身份由宿主工作区目录确定，子任务记录始终另存于父工作区的 subagent-runs。
	const manager = SessionManager.open(task.sessionFile, remote ? cwd : undefined, cwd);
	const runtime = await openWorkspaceSession(manager, {
		remote, signal, trust: new Map(task.trusted === undefined ? [] : [[cwd, task.trusted]]),
		event: { type: "session_start", reason: "startup" }, cachedScope: undefined,
		mcp: { changed() {}, openUrl() {} },
		host: { kind: "subagent", ui, parentApproval: approve, tools: task.tools, selection: task, profile: task.profile },
		onModels(_config, error) { if (error) ui.notify(error); },
	});
	const { session } = runtime;
	const abort = () => { void session.abort(); };
	const requestPause = () => session.pause();
	pause.addEventListener("abort", requestPause, { once: true });
	signal.addEventListener("abort", abort, { once: true });
	try {
		if (!pause.aborted) await session.start();
		signal.throwIfAborted();
		if (pause.aborted) return send({ type: "paused" });
		session.subscribe(event => {
			const frame = childEvent(event);
			if (frame) send(frame);
			if (frame?.type === "message_start" || event.type === "turn_end" || event.type === "compaction_end") {
				send({ type: "context", context: session.recovery.getContextUsage() ?? null });
			}
		});
		if (task.checkpointId) {
			await session.resume(task.checkpointId);
		} else {
			if (task.codexSpeed && task.codexSpeed !== "normal" && supportsCodexSpeed(session.model?.provider)) {
				session.appendEntry(CODEX_SPEED_ENTRY, task.codexSpeed);
			}
			await session.prompt(task.task);
		}
		await session.waitForIdle();
		if (pause.aborted) {
			const checkpointId = session.checkpointId;
			if (checkpointId) send({ type: "paused", checkpointId });
		}
	} finally {
		pause.removeEventListener("abort", requestPause);
		signal.removeEventListener("abort", abort);
		await runtime.dispose();
	}
}

export async function runChild() {
	const controller = new AbortController();
	const { signal } = controller;
	const cancel = () => controller.abort();
	process.once("SIGTERM", cancel);
	try {
		const channel = await takeChildTask(process.env, signal);
		if (!channel) return send({ type: "paused" });
		const { task, approve, waitForPause } = channel;
		const pause = new AbortController();
		void waitForPause().then(() => pause.abort(), cancel);
		const remote = task.remote && await connectWorkspace(task.remote, signal);
		const closeRemote = () => { void remote?.dispose(); };
		signal.addEventListener("abort", closeRemote, { once: true });
		try {
			await runTask(task, approve, remote, signal, pause.signal);
		} finally {
			signal.removeEventListener("abort", closeRemote);
			await remote?.dispose();
		}
	} catch (error) {
		if (!signal.aborted) console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	} finally {
		process.off("SIGTERM", cancel);
		controller.abort();
		await new Promise<void>(resolve => process.stdout.write("", () => resolve()));
	}
}
