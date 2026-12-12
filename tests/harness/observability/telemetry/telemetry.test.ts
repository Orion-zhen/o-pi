import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeTelemetry } from "../../../../src/harness/tools/files/telemetry/write.ts";
import { readTelemetryDirectory } from "../../../../src/harness/observability/telemetry/report/read.ts";
import { captureGitRevision } from "../../../../src/harness/observability/telemetry/revision.ts";
import { TelemetryService } from "../../../../src/harness/observability/telemetry/service.ts";
import { webFetchTelemetry } from "../../../../src/harness/tools/web/telemetry/webfetch.ts";
import { assistant } from "../../../gui/helpers/transcript-fixtures.ts";
import { deferred } from "../../../helpers/async.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-telemetry-");
preserveEnv("HOME", "USERPROFILE");
const git = vi.fn(captureGitRevision);
const notify = vi.fn();
let service: TelemetryService;
beforeEach(() => {
	setTestHome(temp.path);
	git.mockReset();
	notify.mockClear();
	service = new TelemetryService(git);
	service.registerTool("write", writeTelemetry);
});
afterEach(() => service.onSessionShutdown());

function start(cwd = temp.path) {
	service.onSessionStart({ type: "session_start", reason: "startup" }, { cwd, sessionId: "session", notify });
}
const input = { path: "note.txt", content: "private body" };
function write(toolCallId: string, parentToolCallId?: string) {
	const call = { toolCallId, toolName: "write", ...(parentToolCallId && { parentToolCallId }) };
	const result = { content: [{ type: "text" as const, text: "written" }], details: {
		status: "written", path: input.path, bytes: 12, after_size_bytes: 12, action: "create", after_version: "v1", diff: input.content,
	} };
	service.onToolExecutionStart({ type: "tool_execution_start", ...call, args: input });
	service.onToolResult({ type: "tool_result", ...call, input, ...result, isError: false });
	service.onToolExecutionEnd({ type: "tool_execution_end", ...call, result, durationMs: 12.5, isError: false });
}
async function saved() {
	await service.onSessionShutdown();
	const { records, invalid_lines } = await readTelemetryDirectory();
	expect(invalid_lines).toBe(0);
	return records;
}

describe("遥测收集与写盘", () => {
	it("没有完成的工具调用不创建日志", async () => {
		start();
		service.onToolExecutionStart({ type: "tool_execution_start", toolCallId: "pending", toolName: "write", args: input });
		await service.onSessionShutdown();
		await expect(stat(path.join(temp.path, ".pi/telemetry/runs"))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("执行完成只保存工具摘要，被拦截的调用没有执行耗时", async () => {
		start();
		write("executed");
		const blocked = { toolCallId: "blocked", toolName: "write" };
		service.onToolExecutionStart({ type: "tool_execution_start", ...blocked, args: input });
		service.onToolExecutionEnd({ type: "tool_execution_end", ...blocked, isError: true,
			result: { content: [{ type: "text", text: "Blocked by extension" }], details: {} } });
		const [run, executed, rejected] = await saved();
		expect(executed).toMatchObject({ duration_ms: 12.5, output_chars: 7, output_lines: 1, targets: [{ value: input.path }], fields: { input_content_chars: 12 } });
		expect(rejected).toMatchObject({ call_id: "blocked", status: "error" });
		expect(rejected).not.toHaveProperty("duration_ms");
		const file = path.join(temp.path, `.pi/telemetry/runs/${run?.run_id}.jsonl`);
		expect(await readFile(file, "utf8")).not.toContain(input.content);
		if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
	});

	it("会话切换前完成的调用按顺序写入旧文件，新快照不混入旧调用", async () => {
		start();
		const pending = deferred<undefined>();
		git.mockReturnValueOnce(pending.promise);
		const oldId = service.snapshot().run_id;
		let closing: Promise<void>;
		try {
			write("old-1");
			await expect.poll(() => git.mock.calls.length).toBe(1);
			write("old-2");
			closing = service.onSessionShutdown();
			service.onSessionStart({ type: "session_start", reason: "new" }, { cwd: temp.path, sessionId: "new", notify });
			write("new-1");
		} finally { pending.resolve(undefined); }
		await Promise.all([closing, service.onSessionShutdown()]);
		const current = service.snapshot();
		const log = async (id: string | undefined) => (await readFile(path.join(temp.path, `.pi/telemetry/runs/${id}.jsonl`), "utf8"))
			.trimEnd().split("\n").map(line => JSON.parse(line) as unknown);
		expect(await log(oldId)).toMatchObject([{ session_id: "session" }, { call_id: "old-1" }, { call_id: "old-2" }]);
		expect(current.records).toMatchObject([{ session_id: "new" }, { call_id: "new-1", call_index: 0 }]);
		expect(await log(current.run_id)).toEqual(current.records);
	});

	it("远端 Git 查询失败仍保存工作区和调用", async () => {
		git.mockRejectedValueOnce(new Error("SSH connection closed"));
		start("/remote/repo");
		write("remote");
		const [run, call] = await saved();
		expect(git).toHaveBeenCalledWith("/remote/repo");
		expect(run).toMatchObject({ cwd: "/remote/repo", session_id: "session" });
		expect(run).not.toHaveProperty("git");
		expect(call).toMatchObject({ call_id: "remote" });
	});

	it("脚本子调用继承当轮响应模型，但不属于助手发起的批次", async () => {
		start();
		const args = { code: `await tools.write(${JSON.stringify(input)})` };
		for (const [index, model] of ["fast", "precise"].entries()) {
			const parent = { toolCallId: model, toolName: "codemode" };
			service.onTurnStart({ type: "turn_start", turnIndex: index, timestamp: index }, { thinking: "off", model: { provider: "router", id: "auto" } });
			service.onMessageEnd({ type: "message_end", message: {
				...assistant([{ type: "toolCall", id: model, name: "codemode", arguments: args }]), provider: "physical", model,
			} });
			service.onToolExecutionStart({ type: "tool_execution_start", ...parent, args });
			write(`${model}/1`, model);
			service.onToolExecutionEnd({ type: "tool_execution_end", ...parent, result: { content: [], details: {} }, isError: false, durationMs: 20 });
		}
		const calls = (await saved()).filter(record => record.type === "call");
		expect(calls.map(call => call.model?.id)).toEqual(["fast", "fast", "precise", "precise"]);
		expect(calls[0]).toMatchObject({ parent_call_id: "fast" });
		expect(calls[0]).not.toHaveProperty("batch");
		expect(calls[1]).toMatchObject({ selected_model: { provider: "router", id: "auto" }, batch: { size: 1, index: 0 } });
	});

	it("过长的 URL 只留哈希，仍记录请求错误码", async () => {
		start();
		service.registerTool("webfetch", webFetchTelemetry);
		const input = { url: `https://example.com/?q=${"s".repeat(600)}` };
		const call = { toolCallId: "fetch", toolName: "webfetch" };
		const result = { content: [{ type: "text" as const, text: "Not found" }], details: {
			status: "failed", http_status: 404, requested_url: input.url, error: { code: "HTTP_ERROR", message: "Not found" },
		} };
		service.onToolExecutionStart({ type: "tool_execution_start", ...call, args: input });
		service.onToolResult({ type: "tool_result", ...call, input, ...result, isError: true });
		service.onToolExecutionEnd({ type: "tool_execution_end", ...call, result, isError: true, durationMs: 20 });
		const [, record] = await saved();
		expect(record).toMatchObject({ status: "error", error: { code: "HTTP_ERROR" }, fields: { telemetry_input_limited: true },
			targets: [{ kind: "url", value: expect.stringMatching(/^sha256:/u) }] });
		expect(JSON.stringify(record)).not.toContain(input.url);
	});

	it("写盘失败只通知一次，后续工具调用不再采集", async () => {
		start();
		await mkdir(path.join(temp.path, ".pi"));
		await writeFile(path.join(temp.path, ".pi/telemetry"), "not a directory");
		write("first");
		await expect.poll(() => service.snapshot().enabled).toBe(false);
		write("later");
		expect(notify.mock.calls).toEqual([["Telemetry disabled for this run after a write failure."]]);
		expect(service.snapshot()).toMatchObject({ records: [], pending_calls: 0 });
	});
});
