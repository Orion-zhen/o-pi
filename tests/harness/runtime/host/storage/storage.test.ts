import { SessionManager } from "../../../../../src/harness/session/history/manager.ts";
import { localSessionStorageKey } from "../../../../../src/harness/platform/storage/agent-paths.ts";
import { subagentSessionFile } from "../../../../../src/harness/tools/subagent/session-file.ts";
import { MessagePayloads } from "../../../../../src/harness/runtime/presentation/projection/payloads.ts";
import { SubagentRuns } from "../../../../../src/harness/runtime/host/projection/subagent-runs.ts";
import { assistant } from "../../../../helpers/transcript-fixtures.ts";
import { mkdir, readFile, stat, unlink, utimes } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppHost } from "../../../../../src/harness/runtime/host/host.ts";
import type { AppClient } from "../../../../../src/harness/runtime/host/client.ts";
import type { StorageEntry } from "../../../../../src/harness/runtime/presentation/storage.ts";
import { JsonlTelemetryWriter } from "../../../../../src/harness/observability/telemetry/writer.ts";
import { telemetryRunsDirectory, userHistoryPath } from "../../../../../src/harness/platform/storage/paths.ts";
import { runBash } from "../../../tools/shell/fixture.ts";
import { UserHistoryStore } from "../../../../../src/harness/platform/storage/user-history.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../../helpers/lifecycle.ts";
import { storeSession } from "../../../../helpers/session-fixture.ts";

vi.mock("node:fs/promises", { spy: true });

const temp = useTempDir("opi-storage-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "TMPDIR", "TMP", "TEMP");
let client: AppClient;

beforeEach(async () => {
	setTestHome(temp.path);
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, ".pi", "agent");
	const temporary = path.join(temp.path, "tmp");
	await mkdir(temporary);
	process.env.TMPDIR = process.env.TMP = process.env.TEMP = temporary;
	client = new AppHost().createClient();
});
afterEach(async () => { await client.host.dispose(); });

async function entries(): Promise<StorageEntry[]> {
	return (await client.query({ query: "storage" }, null)).groups.flatMap((group) => group.entries);
}
function entryAt(entries: StorageEntry[], file: string): StorageEntry {
	const entry = entries.find((entry) => entry.path === file);
	if (!entry) throw new Error(`未扫描到存储条目：${file}`);
	return entry;
}

describe("存储清理", () => {
	it("子会话回放可读取完整变更，从存储管理删除后不能重开", async () => {
		const storageKey = () => localSessionStorageKey(temp.path);
		const file = subagentSessionFile(storageKey(), "edit-run");
		const manager = SessionManager.open(file, path.dirname(file), temp.path);
		const args = { path: "report.md", content: "检查结果\n".repeat(6000) };
		const diff = Array.from({ length: 6000 }, (_, i) => `+${i + 1} 检查结果`).join("\n");
		manager.appendMessage(assistant([{ type: "toolCall", id: "save", name: "write", arguments: args }]));
		manager.appendMessage({ role: "toolResult", toolName: "write", toolCallId: "save", timestamp: 101,
			content: [{ type: "text", text: "已写入 report.md" }], details: { diff }, isError: false });
		const payloads = new MessagePayloads();
		const reader = new SubagentRuns(storageKey, payloads);
		const result = reader.read("edit-run", 0).messages.at(-1);
		if (result?.role !== "toolResult" || !result.output.fullId) throw new Error("缺少完整变更引用");
		expect(payloads.toolOutput(result.output.fullId).details).toMatchObject({ diff });
		const { groups } = await client.query({ query: "storage" }, null);
		const entry = entryAt(groups.find(group => group.id === "subagent-runs")?.entries ?? [], file);
		await client.dispatch({ action: "removeStorage", ids: [entry.id] }, null);
		expect(() => reader.read("edit-run", 0)).toThrow("没有已保存的子会话记录");
	});

	it("输入历史在扫描后被追加时拒绝删除，刷新清理后仍可继续记录", async () => {
		const initial = await client.query({ query: "storage" }, null);
		expect(initial.groups.find((group) => group.id === "sessions")).toMatchObject({ entries: [], error: null });
		const history = new UserHistoryStore();
		await history.append({ cwd: temp.path, session: "first", text: "首次输入" });
		const selected = entryAt(await entries(), userHistoryPath());
		await history.append({ cwd: temp.path, session: "second", text: "其他窗口的输入" });
		await expect(client.dispatch({ action: "removeStorage", ids: [selected.id] }, null)).rejects.toThrow("条目已变化");
		expect((await history.load(temp.path)).map((record) => record.text)).toEqual(["首次输入", "其他窗口的输入"]);
		const refreshed = entryAt(await entries(), userHistoryPath());
		await client.dispatch({ action: "removeStorage", ids: [refreshed.id] }, null);
		expect(await history.load(temp.path)).toEqual([]);
		await history.append({ cwd: temp.path, session: "second", text: "清理后的输入" });
		expect((await history.load(temp.path)).map((record) => record.text)).toEqual(["清理后的输入"]);
	});

	it("临时文件分组保留最近 24 小时的 Shell 日志，过期后可清理", async () => {
		const result = await runBash(temp.path, "echo 'build failed' >&2; exit 1");
		const file = result.details.full_output_path;
		if (!file) throw new Error("缺少失败命令的日志");
		expect(entryAt(await entries(), file).blocked).toContain("24 小时");
		const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
		await utimes(file, twoDaysAgo, twoDaysAgo);
		const { groups } = await client.query({ query: "storage" }, null);
		const temporary = groups.find((group) => group.id === "temporary");
		expect(temporary?.paths).toContain(path.join(temp.path, "tmp", "o-pi", "shell"));
		const entry = entryAt(temporary?.entries ?? [], file);
		await client.dispatch({ action: "removeStorage", ids: [entry.id] }, null);
		await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("正在写入的遥测不可删除，关闭写入后刷新即可清理", async () => {
		const errors: unknown[] = [];
		const writer = await JsonlTelemetryWriter.open("storage-test", (error) => errors.push(error));
		const file = path.join(telemetryRunsDirectory(), "storage-test.jsonl");
		try {
			writer.append({ type: "run", run_id: "storage-test", session_id: "session", at: new Date().toISOString(), reason: "startup", cwd: temp.path });
			await expect.poll(async () => (await stat(file)).size).toBeGreaterThan(0);
			const active = entryAt(await entries(), file);
			expect(active.blocked).toBe("正在使用");
			await expect(client.dispatch({ action: "removeStorage", ids: [active.id] }, null)).rejects.toThrow("正在使用");
		} finally { await writer.close(); }
		expect(errors).toEqual([]);
		const closed = entryAt(await entries(), file);
		expect(closed.blocked).toBeNull();
		await client.dispatch({ action: "removeStorage", ids: [closed.id] }, null);
		await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("会话批量删除部分失败时保留原始错误，刷新后可清理剩余会话", async () => {
		const options = { cwd: path.join(temp.path, "project"), agentDir: path.join(temp.path, ".pi", "agent"), provider: "fixture" };
		const first = await storeSession({ ...options, name: "第一个会话" });
		const second = await storeSession({ ...options, name: "第二个会话" });
		const scanned = await entries();
		const ids = [first, second].map((file) => entryAt(scanned, file).id);
		const deleted: string[] = [];
		client.subscribe(event => { if (event.type === "sessionsDeleted") deleted.push(...event.paths); });
		const fs = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
		const failure = Object.assign(new Error("文件被其他程序占用"), { code: "EBUSY" });
		vi.mocked(unlink).mockImplementation(async (file) => {
			if (file === second) throw failure;
			return fs.unlink(file);
		});
		try {
			await expect(client.dispatch({ action: "removeStorage", ids }, null)).rejects.toMatchObject({ code: "EBUSY", message: failure.message });
			expect(deleted).toEqual([first]);
			await expect(readFile(first)).rejects.toMatchObject({ code: "ENOENT" });
			expect(await readFile(second, "utf8")).toContain("第二个会话");
		} finally { vi.mocked(unlink).mockImplementation(fs.unlink); }
		const refreshed = await entries();
		expect(refreshed.some((entry) => entry.path === first)).toBe(false);
		await client.dispatch({ action: "removeStorage", ids: [entryAt(refreshed, second).id] }, null);
		await expect(readFile(second)).rejects.toMatchObject({ code: "ENOENT" });
	});
});
