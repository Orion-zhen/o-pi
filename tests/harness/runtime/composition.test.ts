import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { openTestSession, type TestSession } from "../../helpers/session.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readTelemetryDirectory } from "../../../src/harness/observability/telemetry/report/read.ts";
import { startModelServer, type ModelRequest, type ModelResponse } from "../../helpers/model-server.ts";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { ImageContent } from "@earendil-works/pi-ai";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";

const temp = useTempDir("opi-sdk-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let cwd: string;
let agentDir: string;
const runtimes: TestSession[] = [];
let server: Awaited<ReturnType<typeof startModelServer>>;
let reply: (request: ModelRequest) => ModelResponse;

beforeEach(async () => {
	setTestHome(temp.path);
	cwd = path.join(temp.path, "workspace");
	agentDir = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_OFFLINE = "1";
	await mkdir(cwd, { recursive: true });
	await mkdir(path.join(agentDir, "configs"), { recursive: true });
	reply = (request) => {
		const count = request.messages.filter((message) => message.role === "tool").length;
		if (count === 0) return { tool: "read", args: { path: "input.txt" } };
		if (count === 1) return { tool: "write", args: { path: "output.txt", content: "written through SDK\n" } };
		return { text: "SDK completed" };
	};
	server = await startModelServer((request) => reply(request));
	await writeFile(path.join(cwd, "input.txt"), "SDK fixture\n");
	await writeFile(path.join(agentDir, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	await writeFile(
		path.join(agentDir, "settings.json"),
		JSON.stringify({
			defaultProvider: "sdk-fixture",
			defaultModel: "test",
			defaultThinkingLevel: "off",
			compaction: { enabled: false },
			retry: { enabled: false },
		}),
	);
	await writeFile(
		path.join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				"sdk-fixture": {
					baseUrl: server.url,
					api: "openai-completions",
					apiKey: "fixture",
					models: [
						{
							id: "test",
							name: "SDK fixture",
							reasoning: false,
							input: ["text"],
							contextWindow: 128000,
							maxTokens: 4096,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						},
					],
				},
			},
		}),
	);
});

async function disposeRuntimes() {
	while (runtimes.length) await runtimes.pop()?.dispose();
}

afterEach(async () => {
	try {
		await disposeRuntimes();
	} finally {
		await server.close();
	}
});

async function createRuntime() {
	const runtime = await openTestSession(SessionManager.inMemory(cwd));
	runtimes.push(runtime);
	return runtime;
}

describe("原生会话集成", () => {
	async function call(host: TestSession, response: ModelResponse) {
		let next: ModelResponse | undefined = response;
		reply = () => { const result = next ?? { text: "done" }; next = undefined; return result; };
		await host.session.prompt("执行文件操作");
		const result = host.session.messages.findLast((message) => message.role === "toolResult");
		if (result?.role !== "toolResult") throw new Error("缺少工具结果");
		return result;
	}

	it("真实工具完成后只写一份遥测，参数修复和版本被记录而正文不落入日志", async () => {
		const host = await createRuntime();
		await call(host, { tool: "read", args: { path: "@input.txt", extra: true } });
		await call(host, { tool: "write", args: { path: "output.txt", content: "private-written-body" } });
		await disposeRuntimes();
		const { records } = await readTelemetryDirectory(path.join(temp.path, ".pi", "telemetry", "runs"));
		const calls = records.filter((record) => record.type === "call");
		expect(calls.map((record) => record.tool)).toEqual(["read", "write"]);
		expect(calls[0]).toMatchObject({ status: "success", repair: { status: "repaired" }, targets: [{ value: "input.txt" }] });
		expect(calls[1]).toMatchObject({ status: "success", targets: [{ value: "output.txt" }] });
		expect(JSON.stringify(records)).not.toContain("private-written-body");
		expect(JSON.stringify(records)).not.toContain("SDK fixture\\n");
		expect(records.filter((record) => record.type === "run")).toHaveLength(1);
	});

	it("两个会话共用一套配置时，遥测与工具状态彼此独立", async () => {
		const first = await createRuntime();
		const second = await createRuntime();
		await call(first, { tool: "read", args: { path: "input.txt" } });
		await call(second, { tool: "write", args: { path: "second.txt", content: "second" } });
		await call(first, { tool: "edit", args: { path: "input.txt", edits: [{ old: "SDK fixture", new: "first" }] } });
		await disposeRuntimes();
		const { records } = await readTelemetryDirectory(path.join(temp.path, ".pi", "telemetry", "runs"));
		const runs = records.filter((record) => record.type === "run");
		expect(runs).toHaveLength(2);
		const toolsByRun = runs.map((run) => records.filter((record) => record.type === "call" && record.run_id === run.run_id)
			.map((record) => record.type === "call" ? record.tool : ""));
		expect(toolsByRun).toEqual(expect.arrayContaining([["read", "edit"], ["write"]]));
		expect(await readFile(path.join(cwd, "input.txt"), "utf8")).toBe("first\n");
	});

	it.each([
		{ tool: "edit", args: { path: "input.txt", edits: [] } },
		{ tool: "edit", args: { path: "input.txt", edits: [{ old: "SDK fixture" }] } },
		{ tool: "write", args: { path: "input.txt", content: { value: 1 } } },
		{ tool: "read", args: { path: "input.txt", lines: "1", pages: "1" } },
	])("模型传入非法文件参数时拒绝执行：$tool $args", async (response) => {
		const host = await createRuntime();
		expect((await call(host, response)).isError).toBe(true);
		expect(await readFile(path.join(cwd, "input.txt"), "utf8")).toBe("SDK fixture\n");
	});

	it.each([false, true])("重载后保留已读版本，但拒绝覆盖重载期间的外部修改：%s", async (changed) => {
		const host = await createRuntime();
		await call(host, { tool: "read", args: { path: "input.txt" } });
		if (changed) await writeFile(path.join(cwd, "input.txt"), "external\n");
		await host.session.reload(new AbortController().signal);
		const result = await call(host, { tool: "edit", args: {
			path: "input.txt", edits: [{ old: changed ? "external" : "SDK fixture", new: "updated" }],
		} });
		expect(result.isError, JSON.stringify(result.content)).toBe(changed);
		expect(await readFile(path.join(cwd, "input.txt"), "utf8")).toBe(changed ? "external\n" : "updated\n");
	});

	it.each(["during", "before", "after"])("只采纳自身 Bash 执行期间的已读文件变化：%s", async (phase) => {
		const host = await createRuntime();
		host.session.loadout.setActiveToolsByName(["read", "bash", "edit"]);
		await call(host, { tool: "read", args: { path: "input.txt" } });
		if (phase === "before") await writeFile(path.join(cwd, "input.txt"), "external\n");
		await call(host, { tool: "bash", args: { command: "printf 'formatted\\n' > input.txt; printf 'new\\n' > created.txt; exit 3" } });
		if (phase === "after") await writeFile(path.join(cwd, "input.txt"), "external\n");
		const result = await call(host, { tool: "edit", args: {
			path: "input.txt", edits: [{ old: phase === "after" ? "external" : "formatted", new: "updated" }],
		} });
		expect(result.isError).toBe(phase !== "during");
		expect(await readFile(path.join(cwd, "input.txt"), "utf8")).toBe(phase === "during" ? "updated\n" : phase === "after" ? "external\n" : "formatted\n");
		const unobserved = await call(host, { tool: "edit", args: { path: "created.txt", edits: [{ old: "new", new: "changed" }] } });
		expect(unobserved.isError).toBe(true);
		expect(await readFile(path.join(cwd, "created.txt"), "utf8")).toBe("new\n");
	});

	it.each([true, false])("图片附件及 read 结果统一按模型处理，切换模型不改历史（autoResize：%s）", async (autoResize) => {
		const canvas = createCanvas(2400, 1200);
		canvas.getContext("2d").fillRect(0, 0, 2400, 1200);
		const bytes = canvas.toBuffer("image/png");
		await writeFile(path.join(cwd, "input.txt"), bytes);
		await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
			"sdk-fixture": { baseUrl: server.url, api: "openai-completions", apiKey: "fixture", models: [
				{ id: "test", input: ["text", "image"], inputLimits: { images: { resize: { maxWidth: 2300, maxHeight: 2300 } } } },
				{ id: "small", input: ["text", "image"], inputLimits: { images: { resize: { maxWidth: 64, maxHeight: 64 } } } },
			] },
		} }), { mode: 0o600 });
		const host = await createRuntime();
		const selected = host.services.modelRuntime.getModel("sdk-fixture", "test");
		if (!selected) throw new Error("vision model missing");
		await host.session.setModel(selected);
		expect(host.session.model?.inputLimits).toEqual({ images: { resize: { maxWidth: 2300, maxHeight: 2300 } } });
		host.services.settingsManager.setImageAutoResize(autoResize);
		const image: ImageContent = { type: "image", data: bytes.toString("base64"), mimeType: "image/png" };
		await host.session.prompt("Read image", { images: [image] });
		const images = host.session.messages.flatMap((message) =>
			(message.role === "user" || message.role === "toolResult") && Array.isArray(message.content) ? message.content.filter((block): block is ImageContent => block.type === "image") : []);
		expect(images).toHaveLength(2);
		for (const block of images) {
			const decoded = await loadImage(Buffer.from(block.data, "base64"));
			expect(decoded.width).toBe(autoResize ? 2300 : 2400);
		}
		const history = structuredClone(host.session.sessionManager.getEntries());
		const small = host.services.modelRuntime.getModel("sdk-fixture", "small");
		if (!small) throw new Error("small model missing");
		await host.session.setModel(small);
		await host.session.prompt("Next image", { images: [image] });
		const next = host.session.messages.findLast((message) => message.role === "user");
		if (!next || !Array.isArray(next.content)) throw new Error("attachment missing");
		const attachment = next.content.find((block): block is ImageContent => block.type === "image");
		if (!attachment) throw new Error("attachment missing");
		expect((await loadImage(Buffer.from(attachment.data, "base64"))).width).toBe(autoResize ? 64 : 2400);
		expect(host.session.sessionManager.getEntries().slice(0, history.length)).toEqual(history);
	});

	it("排队期间切换模型，附件按投递时的模型限制缩放并写入历史", async () => {
		reply = () => ({ text: "done" });
		await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
			"sdk-fixture": { baseUrl: server.url, api: "openai-completions", apiKey: "fixture", models: [
				{ id: "test", input: ["text", "image"] },
				{ id: "small", input: ["text", "image"], inputLimits: { images: { resize: { maxWidth: 64 } } } },
			] },
		} }));
		const { session } = await createRuntime();
		const small = session.modelRuntime.getModel("sdk-fixture", "small");
		if (!small) throw new Error("缺少小图模型");
		const data = createCanvas(256, 128).toBuffer("image/png").toString("base64");
		session.agent.subscribe(async event => {
			if (event.type !== "agent_start") return;
			await session.prompt("follow-up", { streamingBehavior: "followUp", images: [{ type: "image", data, mimeType: "image/png" }] });
			await session.setModel(small);
		});
		await session.prompt("initial");
		const entry = session.sessionManager.getBranch().findLast(e => e.type === "message" && e.message.role === "user");
		if (entry?.type !== "message" || entry.message.role !== "user" || !Array.isArray(entry.message.content)) throw new Error("缺少排队消息");
		const image = entry.message.content.find(block => block.type === "image");
		if (!image) throw new Error("缺少附件");
		expect((await loadImage(Buffer.from(image.data, "base64"))).width).toBe(64);
		expect(session.input.queue.followUp).toEqual([]);
	});

	it.each([true, false])("HEIC 格式转换不受自动缩放开关影响（autoResize：%s）", async (autoResize) => {
		const bytes = await readFile(new URL("../../fixtures/heic/split.heic", import.meta.url));
		await writeFile(path.join(cwd, "input.txt"), bytes);
		await writeFile(path.join(agentDir, "models.json"), JSON.stringify({ providers: {
			"sdk-fixture": { baseUrl: server.url, api: "openai-completions", apiKey: "fixture", models: [
				{ id: "test", input: ["text", "image"], inputLimits: { images: { resize: { maxWidth: 32, maxHeight: 32 } } } },
			] },
		} }));
		const host = await createRuntime();
		host.services.settingsManager.setImageAutoResize(autoResize);
		await host.session.prompt("Read image");
		const result = host.session.messages.find((message) => message.role === "toolResult" && message.toolName === "read");
		if (!result || result.role !== "toolResult") throw new Error("缺少 read 结果");
		const image = result.content.find((block) => block.type === "image");
		if (!image || image.type !== "image") throw new Error("缺少 HEIC 转换图片");
		const decoded = await loadImage(Buffer.from(image.data, "base64"));
		expect(decoded.width).toBe(autoResize ? 32 : 64);
		expect(decoded.height).toBe(autoResize ? 16 : 32);
		expect(await readFile(path.join(cwd, "input.txt"))).toEqual(bytes);
	});

	it("skill 工具在删除旧工具结果后重新披露正文", async () => {
		const skillDir = path.join(agentDir, "skills", "demo");
		await mkdir(skillDir, { recursive: true });
		await writeFile(path.join(skillDir, "SKILL.md"), "---\nname: demo\ndescription: test skill\n---\nUnique skill body.\n");
		reply = (request) => {
			const lastUser = request.messages.findLastIndex((message) => message.role === "user");
			return request.messages.slice(lastUser + 1).some((message) => message.role === "tool")
				? { text: "loaded" } : { tool: "skill", args: { name: "demo" } };
		};
		const host = await createRuntime();
		await host.session.prompt("load demo");
		const manager = host.session.sessionManager;
		const original = manager.getEntries().find((entry) => entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "skill");
		if (!original || original.type !== "message" || original.message.role !== "toolResult") throw new Error("skill result missing");
		expect(JSON.stringify(original.message.content)).toContain("Unique skill body.");
		manager.appendContextEdit(original.id, null);
		host.session.recovery.refreshFinalizedContext();
		await host.session.prompt("load demo again");
		const latest = host.session.messages.findLast((message) => message.role === "toolResult" && message.toolName === "skill");
		if (latest?.role !== "toolResult") throw new Error("skill result missing");
		expect(JSON.stringify(latest.content)).toContain("Unique skill body.");
	});

	it("订阅事件并完成真实文件工具回路", async () => {
		const host = await createRuntime();
		expect(host.diagnostics).toEqual([]);
		const completed: string[] = [];
		const unsubscribe = host.session.subscribe((event) => {
			if (event.type === "tool_execution_end") completed.push(event.toolName);
		});
		try {
			await host.session.prompt("Read input and write output");
		} finally {
			unsubscribe();
		}
		expect(completed).toEqual(["read", "write"]);
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("written through SDK\n");
		expect(JSON.stringify(host.session.messages)).toContain("SDK completed");
	});

	it("会话替换重建工作目录服务，并让应用重新绑定会话", async () => {
		const { session: oldSession, services: oldServices } = await createRuntime();
		await disposeRuntimes();
		const host = await createRuntime();
		expect(host.session).not.toBe(oldSession);
		expect(host.services).not.toBe(oldServices);
		expect(host.cwd).toBe(cwd);
		expect(host.session.model).toMatchObject({ provider: "sdk-fixture", id: "test" });
		expect(host.session.sessionId).not.toBe(oldSession.sessionId);
		await host.session.prompt("Run after session replacement");
		expect(await readFile(path.join(cwd, "output.txt"), "utf8")).toBe("written through SDK\n");
	});
});
