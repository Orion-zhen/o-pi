import { mkdir, mkdtemp } from "node:fs/promises";
import path from "node:path";
import { runAgentProcess, type AgentLaunch, type ProcessRunOptions } from "./process.ts";
import { formatForkAssignment } from "./session-context.ts";
import type { ProcessRunInput } from "./types.ts";

export async function runPiProcess(input: ProcessRunInput, options: ProcessRunOptions = {}) {
	return runAgentProcess(input.timeoutMs, await buildAgentLaunch(input), options);
}

export async function buildAgentLaunch(input: ProcessRunInput, agentFile = input.agent.filePath): Promise<AgentLaunch> {
	const execution = input.execution;
	if (execution.contextMode === "isolated") {
		const args = ["--mode", "json", "-p", "--no-session", "--system-prompt", agentFile];
		if (execution.model !== undefined) args.push("--model", execution.model);
		args.push("--tools", execution.tools.join(","), `Task: ${input.task}`);
		return { args, cwd: execution.cwd, env: { PI_SUBAGENT_CHILD: "1" } };
	}

	const childSessionsRoot = path.join(path.dirname(execution.snapshotPath), "child-sessions");
	await mkdir(childSessionsRoot, { recursive: true, mode: 0o700 });
	const childSessionDir = await mkdtemp(path.join(childSessionsRoot, "run-"));
	const args = [
		"--mode", "json", "-p",
		"--fork", execution.snapshotPath,
		"--session-dir", childSessionDir,
		"--session-id", execution.sessionId,
		"--model", execution.model,
		"--thinking", execution.thinkingLevel,
		"--tools", execution.tools.join(","),
		formatForkAssignment(input.agent.body, input.task),
	];
	return {
		args,
		cwd: execution.cwd,
		env: {
			PI_SUBAGENT_CHILD: "1",
			PI_SUBAGENT_FORK: "1",
			PI_SUBAGENT_FORK_SYSTEM_PROMPT_FILE: execution.systemPromptPath,
		},
	};
}
