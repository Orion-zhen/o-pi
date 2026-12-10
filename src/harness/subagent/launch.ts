import { runAgentProcess, type AgentLaunch, type ProcessRunOptions } from "./process.ts";
import type { ProcessRunInput } from "./types.ts";

export function runPiProcess(input: ProcessRunInput, options: ProcessRunOptions, trusted?: boolean) {
	const launch = buildAgentLaunch(input);
	if (trusted !== undefined) launch.args.unshift(trusted ? "--approve" : "--no-approve");
	return runAgentProcess(input.timeoutMs, launch, options);
}

export function buildAgentLaunch({ agent, model, thinkingLevel, codexSpeed, tools, cwd, task, sessionFile }: ProcessRunInput): AgentLaunch {
	const args = ["--mode", "json", "-p", "--session", sessionFile];
	if (agent) args.push("--system-prompt", agent.filePath);
	args.push("--thinking", thinkingLevel);
	if (model !== undefined) args.push("--model", model);
	if (tools.length) args.push("--tools", tools.join(","));
	else args.push("--no-tools");
	args.push(`Task: ${task}`);
	const env: NodeJS.ProcessEnv = { PI_SUBAGENT_CHILD: agent ? "preset" : "general" };
	if (codexSpeed && codexSpeed !== "normal") env.OPI_SUBAGENT_CODEX_SPEED = codexSpeed;
	return { args, cwd, env };
}
