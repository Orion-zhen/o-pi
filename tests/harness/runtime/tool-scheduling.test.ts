import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, expect, it } from "vitest";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import type { WorkspaceSession } from "../../../src/harness/session/workspace-session.ts";
import { deferred } from "../../helpers/async.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";
import { configureModel } from "../../helpers/model-fixture.ts";
import { startModelServer, type ModelRequest, type ModelResponse } from "../../helpers/model-server.ts";
import { openTestSession } from "../../helpers/session.ts";

const temp = useTempDir("opi-scheduling-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let cwd: string;
let session: WorkspaceSession;
let reply: (request: ModelRequest) => ModelResponse | Promise<ModelResponse>;

beforeEach(async () => {
	cwd = temp.path;
	setTestHome(cwd);
	const agentDir = process.env.PI_CODING_AGENT_DIR = path.join(cwd, "agent");
	process.env.PI_OFFLINE = "1";
	const server = await startModelServer(request => reply(request));
	await configureModel(agentDir, server.url, "fixture");
	const runtime = await openTestSession(SessionManager.create(cwd));
	session = runtime.session;
	return async () => { try { await runtime.dispose(); } finally { await server.close(); } };
});

it("三名子代理同时请求模型，全部返回后才依次启动两条 Bash", async () => {
	session.loadout.setActiveToolsByName(["subagent", "bash"]);
	const release = deferred<ModelResponse>();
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
	const running = session.prompt("委派审查");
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
	await session.prompt("合并文件后读取");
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
	await session.prompt("合并文件后读取");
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
	await session.prompt("继续执行有效命令");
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
	await session.prompt("取消后续调用");
	const results = session.messages.filter(m => m.role === "toolResult");
	expect(results.map(m => m.isError)).toEqual([false, true, true]);
	expect(results.slice(1).map(m => m.durationMs)).toEqual([undefined, undefined]);
	expect(await readFile(path.join(cwd, "input.txt"), "utf8")).toBe("SDK fixture\n");
	await expect(readFile(path.join(cwd, "output.txt"))).rejects.toMatchObject({ code: "ENOENT" });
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
	await session.prompt("尝试不可用的工具");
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
	await session.prompt("检查无效调用");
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
	await session.prompt("停止后续调用");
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
	await session.prompt("等待命令退出");
	expect(session.state.errorMessage).toBe("update failed");
	expect(await readFile(path.join(cwd, "finished.txt"), "utf8")).toBe("done");
	await expect(readFile(path.join(cwd, "later.txt"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("截断的回复由 SDK 拒绝，不启动文件修改", async () => {
	session.loadout.setActiveToolsByName(["write"]);
	reply = request => request.messages.some(m => m.role === "tool") ? { text: "done" } : {
		finish: "length", calls: ["a", "b"].map(name => ({ tool: "write", args: { path: name, content: name } })),
	};
	await session.prompt("截断文件修改");
	const results = session.messages.filter(m => m.role === "toolResult");
	expect(results.map(m => m.isError)).toEqual([true, true]);
	for (const name of ["a", "b"]) await expect(readFile(path.join(cwd, name))).rejects.toMatchObject({ code: "ENOENT" });
});
