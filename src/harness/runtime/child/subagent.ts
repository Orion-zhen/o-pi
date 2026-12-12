import { readFile } from "node:fs/promises";
import { CODEX_SPEED_ENTRY, supportsCodexSpeed } from "../../models/codex-speed/state.ts";
import { prepareRemoteSessionDir } from "../../workspace/remote/session-state/directory.ts";
import { openWorkspaceSession } from "../open-session.ts";
import { connectWorkspace } from "../workspace-bindings/location.ts";
import { SessionManager } from "../../session/history/manager.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { nestedMutation, NESTED_MUTATION_ENTRY } from "../../session/history/nested-mutation.ts";
import type { RemoteWorkspace } from "../../workspace/remote/workspace.ts";
import { takeChildTask, type ParentApproval } from "../../tools/subagent/process/channel.ts";
import { childEvent, type ChildTask } from "../../tools/subagent/process/protocol.ts";

const ui = {
	notify(message: string) { console.error(message); },
	async select() { return undefined; },
	async input() { return undefined; },
};

async function runTask(task: ChildTask, approve: ParentApproval | undefined, remote: RemoteWorkspace | undefined, signal: AbortSignal) {
	const cwd = remote ? await prepareRemoteSessionDir(getAgentDir(), remote.target) : process.cwd();
	// 远端身份由宿主工作区目录确定，子任务记录始终另存于父工作区的 subagent-runs。
	const manager = SessionManager.open(task.sessionFile, remote ? cwd : undefined, cwd);
	const runtime = await openWorkspaceSession(manager, {
		remote, signal, trust: new Map(task.trusted === undefined ? [] : [[cwd, task.trusted]]), selectTrust: ui.select,
		event: { type: "session_start", reason: "startup" }, cachedScope: undefined, title: {},
		...(task.profile && { profilePrompt: await readFile(task.profile, "utf8") }),
		mcp: { ui, changed() {}, openConfig() {}, openUrl() {} },
		presentation: { ui, parentApproval: approve, tools: task.tools }, selection: task,
		onModels(_config, error) { if (error) ui.notify(error); },
	});
	const { session } = runtime;
	const abort = () => { void session.abort(); };
	signal.addEventListener("abort", abort, { once: true });
	try {
		await session.start();
		if (task.codexSpeed && task.codexSpeed !== "normal" && supportsCodexSpeed(session.model?.provider)) {
			session.appendEntry(CODEX_SPEED_ENTRY, task.codexSpeed);
		}
		session.subscribe(event => {
			if (event.type === "tool_execution_end" && event.parentToolCallId && !event.isError) {
				const mutation = nestedMutation(event.toolCallId, event.toolName, event.result);
				if (mutation) session.appendEntry(NESTED_MUTATION_ENTRY, mutation);
			}
			const frame = childEvent(event);
			if (frame) process.stdout.write(JSON.stringify(frame) + "\n");
		});
		signal.throwIfAborted();
		await session.prompt(`Task: ${task.task}`, { expandPromptTemplates: false });
		await session.waitForIdle();
	} finally {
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
		const { task, approve } = await takeChildTask(process.env, signal);
		const remote = task.remote && await connectWorkspace(task.remote, signal);
		const closeRemote = () => { void remote?.dispose(); };
		signal.addEventListener("abort", closeRemote, { once: true });
		try {
			await runTask(task, approve, remote, signal);
		} finally {
			signal.removeEventListener("abort", closeRemote);
			await remote?.dispose();
		}
	} catch (error) {
		if (!signal.aborted) console.error(error instanceof Error ? error.message : error);
		process.exitCode = 1;
	} finally {
		process.off("SIGTERM", cancel);
		await new Promise<void>(resolve => process.stdout.write("", () => resolve()));
	}
}
