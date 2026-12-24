import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { isSubagentCard } from "../../../src/harness/tools/subagent/card.ts";
import type { WorkspaceSession } from "../../../src/harness/session/workspace-session.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";
import { configureModel } from "../../helpers/model-fixture.ts";
import { startModelServer, type ModelRequest, type ModelResponse } from "../../helpers/model-server.ts";
import { openTestSession, type TestSession } from "../../helpers/session.ts";

const temp = useTempDir("opi-scheduling-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let cwd: string;
let runtime: TestSession;
let session: WorkspaceSession;
let reply: (request: ModelRequest) => ModelResponse | Promise<ModelResponse>;

beforeEach(async () => {
	cwd = temp.path;
	setTestHome(cwd);
	const agentDir = process.env.PI_CODING_AGENT_DIR = path.join(cwd, "agent");
	process.env.PI_OFFLINE = "1";
	const server = await startModelServer(request => reply(request));
	await configureModel(agentDir, server.url, "fixture");
	runtime = await openTestSession(SessionManager.create(cwd));
	session = runtime.session;
	return async () => { try { await runtime.dispose(); } finally { await server.close(); } };
});

it("重复暂停并恢复并行子代理，复用已完成结果和子会话中的工具记录", async () => {
	session.loadout.setActiveToolsByName(["subagent", "read"]);
	for (const name of ["a", "b", "c"]) await writeFile(path.join(cwd, name), `content-${name}`);
	let finished = 0, attempts = 0;
	const releases = [Promise.withResolvers<ModelResponse>(), Promise.withResolvers<ModelResponse>()];
	const results: string[] = [];
	reply = request => {
		const messages = JSON.stringify(request.messages);
		if (messages.includes("parent-task")) {
			if (request.messages.at(-1)?.role === "user") return { calls: ["slow-child", "fast-child"].map(task => ({ tool: "subagent", args: { task } })) };
			results.push(...request.messages.filter(m => m.role === "tool").map(m => JSON.stringify(m.content)));
			return { text: "done" };
		}
		if (messages.includes("fast-child")) { finished++; return { text: "fast-answer" }; }
		if (!messages.includes("content-a")) return { tool: "read", args: { path: "a" } };
		return releases[attempts++]?.promise ?? { text: request.messages.filter(m => m.role === "tool").map(m => m.content).join(",") };
	};
	const fast = Promise.withResolvers<void>();
	session.subscribe(event => {
		if (event.type === "tool_execution_end" && !event.isError) fast.resolve();
	});
	try {
		for (const [i, release] of releases.entries()) {
			const running = i === 0 ? session.prompt("parent-task", "followUp") : session.resume();
			await fast.promise;
			await expect.poll(() => attempts, { timeout: 5000 }).toBe(i + 1);
			session.pause();
			release.resolve({ tool: "read", args: { path: i === 0 ? "b" : "c" } });
			await running;
			expect(session.canResume).toBe(true);
			expect(results).toEqual([]);
		}
		await session.resume();
	} finally { for (const release of releases) release.resolve({ text: "cancelled" }); }
	expect(finished).toBe(1);
	expect(results).toEqual([expect.stringMatching(/content-a.*content-b.*content-c/), expect.stringContaining("fast-answer")]);
	expect(session.canResume).toBe(false);
}, 20000);

it("子代理等待自动重试时暂停，恢复后从子检查点继续而不交付上次错误", async () => {
	const file = path.join(cwd, "agent/configs/model.jsonc");
	const settings = JSON.parse(await readFile(file, "utf8"));
	settings.retry = { enabled: true, max_retries: 1, base_delay_seconds: 30, provider: { max_retries: 0 } };
	await writeFile(file, JSON.stringify(settings));
	session.loadout.setActiveToolsByName(["subagent"]);
	let attempts = 0;
	reply = request => {
		if (JSON.stringify(request.messages).includes("parent-task")) {
			return request.messages.at(-1)?.role === "tool" ? { text: "done" } : { tool: "subagent", args: { task: "inspect" } };
		}
		if (++attempts === 1) throw new Error("overloaded");
		return { text: "recovered" };
	};
	let sessionFile: string | undefined;
	session.subscribe(event => {
		if (event.type !== "tool_execution_update") return;
		const details: unknown = event.partialResult.details;
		if (isSubagentCard(details) && details.status === "running" && details.model) sessionFile = details.sessionFile;
	});
	const running = session.prompt("parent-task", "followUp");
	try {
		await expect.poll(() => {
			if (!sessionFile) return false;
			return SessionManager.open(sessionFile).getBranch().some(e => e.type === "context_edit" && e.replacement === null);
		}, { timeout: 5000 }).toBe(true);
	} finally { session.pause(); await running; }
	expect(session.canResume).toBe(true);
	await session.resume();
	expect(session.messages.find(m => m.role === "toolResult")).toMatchObject({
		isError: false, content: [{ text: "recovered" }], details: { status: "completed", sessionFile },
	});
}, 15000);

it("重开会话后排队的子代理沿用委派选择，不重试已失败或已完成的任务", async () => {
	await writeFile(path.join(cwd, "agent/configs/subagent.jsonc"), '{"max_concurrency":1}');
	session.loadout.setActiveToolsByName(["subagent", "read"]);
	const tasks = ["first", "second", "third"];
	const tools: string[][] = [];
	const seen: string[] = [];
	const release = Promise.withResolvers<ModelResponse>();
	reply = request => {
		const content = JSON.stringify(request.messages.at(-1)?.content);
		if (request.messages.at(-1)?.role === "tool") return { text: "done" };
		if (content.includes("parent-task")) return { calls: tasks.map(task => ({ tool: "subagent", args: { task } })) };
		const task = tasks.find(name => content.includes(name)) ?? "unknown";
		seen.push(task);
		tools.push(request.tools?.map(t => t.function.name) ?? []);
		if (seen.length === 1) return { text: "", finish: "length" };
		return seen.length === 2 ? release.promise : { text: task };
	};
	const running = session.prompt("parent-task", "followUp");
	try {
		await expect.poll(() => seen.length, { timeout: 5000 }).toBe(2);
		session.pause();
	} finally { release.resolve({ text: "finished" }); await running; }
	expect(seen).toHaveLength(2);
	const file = session.sessionManager.getSessionFile();
	await runtime.dispose();
	runtime = await openTestSession(SessionManager.open(file));
	session = runtime.session;
	session.loadout.setActiveToolsByName(["subagent", "find"]);
	await session.resume();
	expect(tools.at(-1)).toEqual(["read"]);
	expect(seen.sort()).toEqual(tasks);
	expect(session.messages.filter(m => m.role === "toolResult").map(m => m.isError).sort()).toEqual([false, false, true]);
}, 15000);

it("三名子代理同时请求模型，全部返回后才依次启动两条 Bash", async () => {
	session.loadout.setActiveToolsByName(["subagent", "bash"]);
	const release = Promise.withResolvers<ModelResponse>();
	const commands: string[] = [];
	let children = 0;
	reply = request => {
		if (request.messages.at(-1)?.role === "tool") return { text: "done" };
		if (JSON.stringify(request.messages.at(-1)).includes("review-")) {
			children++;
			return release.promise;
		}
		return { calls: [
			...[1, 2, 3].map(n => ({ tool: "subagent", args: { task: `review-${n}` } })),
			{ tool: "bash", args: { command: "printf first" } },
			{ tool: "bash", args: { command: "printf second" } },
		] };
	};
	session.subscribe(event => {
		if (event.type === "tool_execution_start" && event.toolName === "bash") commands.push(event.args.command);
	});
	const running = session.prompt("委派审查", "followUp");
	try {
		await expect.poll(() => children, { timeout: 5000 }).toBe(3);
		expect(commands).toEqual([]);
	} finally { release.resolve({ text: "reviewed" }); await running; }
	expect(commands).toEqual(["printf first", "printf second"]);
	expect(session.messages.filter(m => m.role === "toolResult").map(m => m.isError)).toEqual([false, false, false, false, false]);
});

it("同轮工具按 Bash 分组，组内并行，失败后仍按提交顺序返回结果", async () => {
	session.loadout.setActiveToolsByName(["read", "bash", "write"]);
	const calls = [
		{ tool: "write", args: { path: "a.txt", content: "a" } },
		{ tool: "write", args: { path: "b.txt", content: "b" } },
		{ tool: "bash", args: { command: "cat a.txt b.txt > result.txt; exit 1" } },
		{ tool: "bash", args: { command: "printf c >> result.txt" } },
		{ tool: "read", args: { path: "result.txt" } },
		{ tool: "write", args: { path: "c.txt", content: "c" } },
	];
	reply = request => request.messages.some(m => m.role === "tool") ? { text: "done" } : { calls };
	const trace: string[] = [];
	session.subscribe(event => {
		if (event.type === "tool_execution_start") trace.push(`+${event.toolName}`);
		if (event.type === "tool_execution_end") trace.push(`-${event.toolName}`);
	});
	await session.prompt("合并文件后读取", "followUp");
	expect(trace.slice(0, 10)).toEqual(["+write", "+write", "-write", "-write", "+bash", "-bash", "+bash", "-bash", "+read", "+write"]);
	const results = session.messages.filter(m => m.role === "toolResult");
	expect(results.map(m => m.toolName)).toEqual(calls.map(c => c.tool));
	expect(results.map(m => m.isError)).toEqual([false, false, true, false, false, false]);
	expect(results[4]?.content).toContainEqual({ type: "text", text: expect.stringContaining("abc") });
});

it("脚本同时提交的调用也按 Bash 分组，不等待外层脚本结束", async () => {
	session.loadout.setActiveToolsByName(["codemode", "read", "bash", "write"]);
	const trace: string[] = [];
	session.subscribe(event => {
		if (event.type === "tool_execution_start" && event.parentToolCallId) trace.push(`+${event.toolName}`);
		if (event.type === "tool_execution_end" && event.parentToolCallId) trace.push(`-${event.toolName}`);
	});
	reply = request => request.messages.at(-1)?.role === "tool" ? { text: "done" } : { tool: "codemode", args: { code: `
		const results = await Promise.all([
			tools.write({ path: "a.txt", content: "a" }),
			tools.write({ path: "b.txt", content: "b" }),
			tools.bash({ command: "cat a.txt b.txt > result.txt" }),
			tools.read("result.txt"),
		]);
		return results[3];` } };
	await session.prompt("合并文件后读取", "followUp");
	const result = session.messages.find(m => m.role === "toolResult");
	expect(trace).toEqual(["+write", "+write", "-write", "-write", "+bash", "-bash", "+read", "-read"]);
	expect(result?.content).toContainEqual({ type: "text", text: expect.stringContaining("ab") });
});

it("预检拒绝的调用不会卡住前组，也不会越过前组提前报错", async () => {
	session.loadout.setActiveToolsByName(["bash"]);
	const completed: string[] = [];
	session.subscribe(event => {
		if (event.type === "tool_execution_end") completed.push(event.toolName);
	});
	let schema: unknown;
	reply = request => {
		if (request.messages.at(-1)?.role === "tool") return { text: "done" };
		schema = request.tools?.find(t => t.function.name === "bash")?.function.parameters;
		return { calls: [
			{ tool: "bash", args: { command: "printf first" } },
			{ tool: "missing", args: {} },
			{ tool: "bash", args: { command: "printf last" } },
		] };
	};
	await session.prompt("继续执行有效命令", "followUp");
	expect(schema).toMatchObject({ properties: { command: { type: "string" } } });
	expect(completed).toEqual(["bash", "missing", "bash"]);
	expect(session.messages.filter(m => m.role === "toolResult").map(m => m.isError)).toEqual([false, true, false]);
});

it("在前组结束时取消，不执行排队中的 Bash 和文件修改", async () => {
	session.loadout.setActiveToolsByName(["read", "bash", "write"]);
	await writeFile(path.join(cwd, "input.txt"), "SDK fixture\n");
	reply = () => ({ calls: [
		{ tool: "read", args: { path: "input.txt" } },
		{ tool: "bash", args: { command: "printf changed > input.txt" } },
		{ tool: "write", args: { path: "output.txt", content: "changed" } },
	] });
	session.subscribe(event => {
		if (event.type === "tool_execution_end" && event.toolName === "read") session.agent.abort();
	});
	await session.prompt("取消后续调用", "followUp");
	const results = session.messages.filter(m => m.role === "toolResult");
	expect(results.map(m => m.isError)).toEqual([false, true, true]);
	expect(results.slice(1).map(m => m.durationMs)).toEqual([undefined, undefined]);
	expect(await readFile(path.join(cwd, "input.txt"), "utf8")).toBe("SDK fixture\n");
	await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("并行组启动时暂停，整组写完后才暂停，继续时不重复保存结果", async () => {
	session.loadout.setActiveToolsByName(["write"]);
	const files = ["a.txt", "b.txt"];
	reply = request => request.messages.at(-1)?.role === "tool" ? { text: "done" } : {
		calls: files.map(name => ({ tool: "write", args: { path: name, content: name } })),
	};
	session.subscribe(event => { if (event.type === "tool_execution_start") session.pause(); });
	await session.prompt("并行写入两个文件", "followUp");
	expect(session.canResume).toBe(true);
	for (const name of files) expect(await readFile(path.join(cwd, name), "utf8")).toBe(name);
	await session.resume();
	expect(session.getLastAssistantText()).toBe("done");
	expect(session.messages.filter(m => m.role === "toolResult")).toHaveLength(2);
});

it.skipIf(process.platform === "win32")("暂停等待当前 Bash 完成，下一条命令留到继续时执行", async () => {
	session.loadout.setActiveToolsByName(["bash"]);
	await writeFile(path.join(cwd, "agent/configs/approval-gate.jsonc"), '{"enabled":false}');
	reply = request => request.messages.some(m => m.role === "tool") ? { text: "done" } : { calls: [
		{ tool: "bash", args: { command: "echo start >> steps; while [ ! -f go ]; do sleep 0.02; done; echo done >> steps" } },
		{ tool: "bash", args: { command: "echo end >> steps" } },
	] };
	const steps = () => readFile(path.join(cwd, "steps"), "utf8");
	const running = session.prompt("分步执行", "followUp");
	try { await expect.poll(steps).toBe("start\n"); }
	finally { session.pause(); await writeFile(path.join(cwd, "go"), ""); await running; }
	expect(await steps()).toBe("start\ndone\n");
	await session.resume();
	expect(await steps()).toBe("start\ndone\nend\n");
	expect(session.messages.filter(m => m.role === "toolResult").map(m => m.isError)).toEqual([false, false]);
});

it("整轮都被 SDK 预检拒绝时，仍按顺序发布失败并提交结果", async () => {
	const names = ["missing1", "missing2"];
	const ended: string[] = [];
	session.subscribe(event => {
		if (event.type === "tool_execution_end") ended.push(event.toolName);
	});
	reply = request => request.messages.some(m => m.role === "tool") ? { text: "done" } : {
		calls: names.map(tool => ({ tool, args: {} })),
	};
	await session.prompt("尝试不可用的工具", "followUp");
	expect(ended).toEqual(names);
	const results = session.messages.filter(m => m.role === "toolResult");
	expect(results.map(m => m.toolName)).toEqual(names);
	expect(results.every(m => m.isError && m.durationMs === undefined)).toBe(true);
});

it("模型未提供调用 ID 时，在启动首个工具前拒绝整轮", async () => {
	session.loadout.setActiveToolsByName(["bash"]);
	const started: string[] = [];
	session.subscribe(event => {
		if (event.type === "tool_execution_start") started.push(event.toolName);
	});
	reply = () => ({ calls: ["first", "second"].map(name => ({ id: "", tool: "bash", args: { command: `printf ${name}` } })) });
	await session.prompt("检查无效调用", "followUp");
	expect(started).toEqual([]);
	expect(session.state.errorMessage).toMatch(/tool call id/i);
});

it.each(["read", "missing"])("%s 结束事件转发失败时收齐当前组，不启动下一组", async tool => {
	session.loadout.setActiveToolsByName(["read", "write", "bash"]);
	const trace: string[] = [];
	session.subscribe(event => {
		if (event.type === "tool_execution_start") trace.push(`+${event.toolName}`);
		if (event.type === "tool_execution_end") {
			trace.push(`-${event.toolName}`);
			if (event.toolName === tool) throw new Error("observer failed");
		}
		if (event.type === "agent_settled") trace.push("settled");
	});
	reply = () => ({ calls: [
		{ tool, args: { path: "input.txt" } },
		{ tool: "write", args: { path: "sibling.txt", content: "done" } },
		{ tool: "bash", args: { command: "printf unexpected" } },
	] });
	await session.prompt("停止后续调用", "followUp");
	expect(session.state.errorMessage).toBe("observer failed");
	expect(trace.slice(0, 2)).toEqual([`+${tool}`, "+write"]);
	expect(trace.slice(2, 4).sort()).toEqual([`-${tool}`, "-write"]);
	expect(trace.slice(4)).toEqual(["settled"]);
	expect(await readFile(path.join(cwd, "sibling.txt"), "utf8")).toBe("done");
});

it("进度通知失败时等待命令收尾，不启动后续修改", async () => {
	session.loadout.setActiveToolsByName(["bash", "write"]);
	reply = () => ({ calls: [
		{ tool: "bash", args: { command: "printf progress; sleep 0.1; printf done > finished.txt" } },
		{ tool: "write", args: { path: "later.txt", content: "later" } },
	] });
	session.subscribe(event => {
		if (event.type === "tool_execution_update") throw new Error("update failed");
	});
	await session.prompt("等待命令退出", "followUp");
	expect(session.state.errorMessage).toBe("update failed");
	expect(await readFile(path.join(cwd, "finished.txt"), "utf8")).toBe("done");
	await expect(readFile(path.join(cwd, "later.txt"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("截断的回复由 SDK 拒绝，不启动文件修改", async () => {
	session.loadout.setActiveToolsByName(["write"]);
	reply = request => request.messages.some(m => m.role === "tool") ? { text: "done" } : {
		finish: "length", calls: ["a", "b"].map(name => ({ tool: "write", args: { path: name, content: name } })),
	};
	await session.prompt("截断文件修改", "followUp");
	const results = session.messages.filter(m => m.role === "toolResult");
	expect(results.map(m => m.isError)).toEqual([true, true]);
	for (const name of ["a", "b"]) await expect(readFile(path.join(cwd, name))).rejects.toMatchObject({ code: "ENOENT" });
});
