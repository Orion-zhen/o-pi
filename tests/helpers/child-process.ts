import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { openChildChannel } from "../../src/harness/tools/subagent/process/channel.ts";
import { ChildProgress } from "../../src/harness/tools/subagent/process/progress.ts";
import type { ChildEvent, ChildTask } from "../../src/harness/tools/subagent/process/protocol.ts";
import { startModelServer } from "./model-server.ts";

/** 两个宿主都执行同一任务，拒绝写入后继续读取流式回复与独立会话。 */
export async function probeChild(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
	const agent = path.join(cwd, ".pi", "agent");
	await mkdir(path.join(agent, "configs"), { recursive: true });
	const sessionFile = path.join(agent, "subagent-runs", "probe.jsonl");
	const task: ChildTask = { sessionFile, task: "check\n中文", tools: ["write"], model: "fixture/test", thinkingLevel: "off", codexSpeed: null };
	const approvals: string[] = [];
	const channel = await openChildChannel(task, async ({ request }) => {
		approvals.push(request.tool);
		return { kind: "denied" };
	}, new AbortController().signal, new AbortController().signal);
	const model = await startModelServer(req => req.messages.at(-1)?.role === "tool"
		? { text: "已拒绝", usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }
		: { tool: "write", args: { path: "blocked.txt", content: "blocked" } });
	try {
		await writeFile(path.join(agent, "models.json"), JSON.stringify({ providers: { fixture: { api: "openai-completions",
			apiKey: "fixture", baseUrl: model.url, models: [{ id: "test" }] } } }));
		await writeFile(path.join(agent, "configs/approval-gate.jsonc"), '{"tools":{"write":{"default_action":"ask"}}}');
		const tmp = path.join(cwd, "tmp");
		await mkdir(tmp);
		const child = promisify(execFile)(command, args, { cwd, windowsHide: true, timeout: 20000,
			env: { ...env, ...channel.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_SUBAGENT_CHILD: "general" } });
		child.child.stdin?.end();
		const { stdout } = await child;
		const progress = new ChildProgress();
		const tools: string[] = [];
		for (const line of stdout.trim().split("\n")) {
			const frame: ChildEvent = JSON.parse(line);
			progress.consume(frame);
			if (frame.type === "tool_execution_start") tools.push(frame.toolName);
		}
		const record = await readFile(sessionFile, "utf8");
		return { approvals, tools, ...progress.summary(), task: record.includes(JSON.stringify(task.task)), denied: record.includes("User denied this tool call") };
	} finally {
		await channel[Symbol.asyncDispose]();
		await model.close();
	}
}

export const childResult = { approvals: ["write"], tools: ["write"], task: true, denied: true, output: "已拒绝", usage: { input: 10, output: 2 } };
