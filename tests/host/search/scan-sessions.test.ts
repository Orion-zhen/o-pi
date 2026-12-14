import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppHost } from "../../../src/host/app-host.ts";
import type { AppClient } from "../../../src/host/client.ts";
import type { SessionSearchHit } from "../../../src/protocol/session-search.ts";
import * as summaryReader from "../../../src/harness/session/history/summary-reader.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";

vi.mock("node:os", async (importOriginal) => ({
	...await importOriginal<typeof import("node:os")>(),
	availableParallelism: () => 12,
}));
const concurrency = 6;
const temp = useTempDir("opi-session-search-");
preserveEnv("PI_CODING_AGENT_DIR");
let host: AppHost;
let client: AppClient;
let cwd: string;
let directory: string;
let sequence: number;
beforeEach(async () => {
	cwd = path.join(temp.path, "project");
	process.env.PI_CODING_AGENT_DIR = path.join(temp.path, "agent");
	directory = path.join(temp.path, "agent", "sessions", "project");
	await mkdir(directory, { recursive: true });
	await mkdir(cwd);
	sequence = 0;
	host = new AppHost(); host.workspaceRoot = cwd;
	client = host.createClient();
});
afterEach(async () => { await host.dispose(); vi.restoreAllMocks(); syncBuiltinESMExports(); });
const message = (role: string, content: unknown) => ({ type: "message", message: { role, content } });
async function store(title: string, entries: unknown[], workspace = cwd) {
	const file = path.join(directory, `${sequence++}.jsonl`);
	await writeFile(file, [
		{ type: "session", cwd: workspace, timestamp: "2026-01-01T00:00:00Z" },
		{ type: "session_info", name: title }, ...entries,
	].map((entry) => JSON.stringify(entry)).join("\n") + "\n");
	return file;
}
async function search(text: string, peer = client) {
	const id = ++sequence;
	let page = await peer.query({ query: "searchSessions", id, cwd, text }, null);
	const hits: SessionSearchHit[] = [...page.hits];
	while (!page.done) {
		page = await peer.query({ query: "continueSessionSearch", id }, null);
		hits.push(...page.hits);
	}
	return hits;
}

describe("会话内容搜索", () => {
	it("标题先返回，正文在同一消息内多关键词 AND，不恢复任何执行实例", async () => {
		const title = await store("中文 SEARCH 标题", []);
		const user = await store("用户记录", [message("user", "中文内容中隔着很多文字，还有 Search 关键词")]);
		const assistant = await store("助手记录", [message("assistant", [{ type: "text", text: "SEARCH 回复中的中文" }])]);
		await store("跨消息", [message("user", "中文"), message("assistant", "search")]);
		await store("另一工作区", [message("user", "中文 search")], path.join(temp.path, "other"));
		const first = await client.query({ query: "searchSessions", id: 1, cwd, text: "中文 search" }, null);
		expect(first.hits.map((hit) => hit.path)).toEqual([title]);
		expect(first.done).toBe(false);
		const second = await client.query({ query: "continueSessionSearch", id: 1 }, null);
		expect(second.hits.map((hit) => hit.path).sort()).toEqual([user, assistant].sort());
		expect(second.done).toBe(true);
		expect(host.sessions.size).toBe(0);
	});

	it("跨读取块、JSON 转义、扩展汉字和大小写映射保持原文高亮", async () => {
		const file = await store("正文", [message("user", "前".repeat(64 * 1024 - 1) + "𠮷😀中文 İSTANBUL ΣΥΖΉΤΗΣΗ")]);
		const hits = await search("𠮷😀中文 i̇stanbul συζήτηση");
		expect(hits).toHaveLength(1);
		expect(hits[0]?.path).toBe(file);
		const excerpt = hits[0]?.excerpt;
		expect(excerpt?.text).toContain("𠮷😀中文 İSTANBUL ΣΥΖΉΤΗΣΗ");
		expect(excerpt?.ranges.map(([start, end]) => excerpt.text.slice(start, end))).toEqual(["𠮷😀中文", "İSTANBUL", "ΣΥΖΉΤΗΣΗ"]);
		const raw = '{"type":"message","message":{"content":"\\ud842\\udfb7\\ud83d\\ude00\\u4e2d\\u6587","role":"user"}}';
		await writeFile(file, JSON.stringify({ type: "session", cwd }) + "\n" + raw + "\n");
		expect(await search("𠮷😀中文")).toHaveLength(1);
	});

	it("只搜索用户和助手文本，不搜索工具、思考和图片，也不跨文本块拼接关键词", async () => {
		await store("排除工具", [message("toolResult", [{ type: "text", text: "独有词" }])]);
		await store("排除思考", [message("assistant", [{ type: "thinking", thinking: "独有词" }])]);
		await store("排除图片", [message("user", [{ type: "image", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=", mimeType: "image/png" }])]);
		await store("跨块词", [message("user", [{ type: "text", text: "独" }, { type: "text", text: "有词" }])]);
		const match = await store("助手回复", [message("assistant", [{ type: "text", text: "独有词" }])]);
		expect((await search("独有词")).map((hit) => hit.path)).toEqual([match]);
		expect(await search("iVBORw0KGgo")).toEqual([]);
	});

	it("长正文摘要围绕首个命中截取，重叠关键词合并高亮且不受查询顺序影响", async () => {
		await store("使用文档", [message("user", "这是较长的背景说明。".repeat(100) + "会话内容搜索" + "这里是后续说明。".repeat(100) + "使用方法")]);
		for (const text of ["使用方法 搜索 内容搜索", "内容搜索 搜索 使用方法"]) {
			const hits = await search(text);
			expect(hits).toHaveLength(1);
			const excerpt = hits[0]?.excerpt;
			expect(excerpt?.ranges.map(([start, end]) => excerpt.text.slice(start, end))).toEqual(["内容搜索"]);
			expect(excerpt?.text.length).toBeLessThan(200);
			expect(excerpt?.text.startsWith("…")).toBe(true);
			expect(excerpt?.text.endsWith("…")).toBe(true);
		}
	});

	it("关键词可以分散在同一条消息的多个文本块，损坏记录与未完成尾行不产生结果", async () => {
		const file = await store("多块", [message("user", [{ type: "text", text: "中文" }, { text: "测试", type: "text" }])]);
		const broken = await store("损坏", []);
		await fs.promises.appendFile(broken, JSON.stringify(message("user", "中文 测试")) + 'bad\n{"type":"message","message":{"role":"user","content":"中文 测试');
		expect((await search("中文 测试")).map((hit) => hit.path)).toEqual([file]);
	});

	it("巨大单行的转义文本和无换行符尾行仍可搜索，损坏行不污染后续记录", async () => {
		const file = await store("长正文", []);
		const content = '背景\n"引号" \\ 路径 𠮷😀 '.repeat(100_000) + "结束关键词";
		await fs.promises.appendFile(file, JSON.stringify(message("user", "不应命中")) + "bad\r\n"
			+ JSON.stringify(message("assistant", [{ text: content, type: "text" }])));
		const hits = await search("𠮷😀 结束关键词");
		expect(hits.map((hit) => hit.path)).toEqual([file]);
		expect(hits[0]?.source).toBe("assistant");
		expect(await search("不应命中")).toEqual([]);
	});

	it("不手动刷新也能搜索外部新增和改名，不返回已删除的标题命中", async () => {
		const file = await store("旧标题", []);
		await client.dispatch({ action: "sessions" }, null);
		await fs.promises.appendFile(file, '{"type":"session_info","name":"外部改名"}\n');
		expect((await search("外部改名")).map((hit) => hit.path)).toEqual([file]);
		const added = await store("外部新增", []);
		expect((await search("外部新增")).map((hit) => hit.path)).toEqual([added]);
		await fs.promises.rm(file);
		expect(await search("外部改名")).toEqual([]);
	});

	it("搜索复用列表标题，文件被替换后按新标题匹配", async () => {
		const file = await store("原来标题", [message("user", "正文关键词")]);
		await client.dispatch({ action: "sessions" }, null);
		const read = vi.spyOn(fs, "createReadStream");
		syncBuiltinESMExports();
		expect(await search("原来标题")).toMatchObject([{ path: file, source: "title" }]);
		expect(read).not.toHaveBeenCalled();
		expect(await search("正文关键词")).toMatchObject([{ path: file, source: "user" }]);
		await writeFile(file + ".tmp", (await fs.promises.readFile(file, "utf8")).replace("原来标题", "替换标题"));
		await fs.promises.rename(file + ".tmp", file);
		expect(await search("替换标题")).toMatchObject([{ path: file, source: "title" }]);
		expect(await search("原来标题")).toEqual([]);
	});

	it("变更后读取失败显示错误，不返回旧目录快照", async () => {
		const file = await store("标题", []);
		await client.dispatch({ action: "sessions" }, null);
		await fs.promises.appendFile(file, '{"type":"session_info","name":"新标题"}\n');
		vi.spyOn(fs, "createReadStream").mockImplementation(() => { throw new Error("读取失败"); });
		syncBuiltinESMExports();
		await expect(search("标题")).rejects.toThrow("读取失败");
	});

	it("暂停拉取期间在途正文读取失败，下一页返回错误并释放搜索任务", async () => {
		for (let index = 0; index < 33; index++) await store("标题", [message("user", "正文命中")]);
		const id = 1;
		await client.query({ query: "searchSessions", id, cwd, text: "正文命中" }, null);
		const delayed = Promise.withResolvers<void>();
		vi.spyOn(summaryReader, "readSessionFile").mockImplementationOnce(() => delayed.promise);
		const next = () => client.query({ query: "continueSessionSearch", id }, null);
		expect((await next()).done).toBe(false);
		delayed.reject(new Error("正文读取失败"));
		await new Promise<void>(resolve => setImmediate(resolve));
		await expect(next()).rejects.toThrow("正文读取失败");
		await expect(next()).rejects.toThrow("搜索任务已结束");
	});

	it("分批拉取不积压扫描，限制文件并发，取消后释放文件", async () => {
		for (let index = 0; index < 80; index++) await store(`标题 ${index}`, [message("user", "正文命中")]);
		const original = fs.createReadStream;
		let active = 0, peak = 0;
		const read = vi.spyOn(fs, "createReadStream").mockImplementation((...args) => {
			const stream = original(...args);
			active++; peak = Math.max(peak, active);
			stream.once("close", () => { active--; });
			return stream;
		});
		syncBuiltinESMExports();
		await client.query({ query: "searchSessions", id: 1, cwd, text: "正文命中" }, null);
		expect(read).toHaveBeenCalledTimes(80);
		expect(active).toBe(0);
		expect(peak).toBeLessThanOrEqual(concurrency);
		read.mockClear(); peak = 0;
		const page = await client.query({ query: "continueSessionSearch", id: 1 }, null);
		expect(page.done).toBe(false);
		expect(page.hits.length).toBeLessThanOrEqual(32);
		await new Promise<void>((resolve) => setTimeout(resolve, 20));
		expect(read.mock.calls.length).toBeLessThanOrEqual(page.scanned + concurrency);
		expect(peak).toBeGreaterThan(1);
		expect(peak).toBeLessThanOrEqual(concurrency);
		await client.dispatch({ action: "cancelSessionSearch", id: 1 }, null);
		expect(active).toBe(0);
	});

	it("不同客户端的摘要和正文搜索共享文件并发预算", async () => {
		for (let index = 0; index < 12; index++) await store(`标题 ${index}`, [message("user", "正文关键词")]);
		const original = fs.createReadStream;
		let active = 0, peak = 0;
		vi.spyOn(fs, "createReadStream").mockImplementation((...args) => {
			const stream = original(...args);
			active++; peak = Math.max(peak, active);
			stream.once("close", () => { active--; });
			return stream;
		});
		syncBuiltinESMExports();
		const other = host.createClient();
		try {
			const results = await Promise.all([search("正文关键词"), search("正文关键词", other)]);
			expect(results.map((hits) => hits.length)).toEqual([12, 12]);
			expect(peak).toBeGreaterThan(1);
			expect(peak).toBeLessThanOrEqual(concurrency);
			expect(active).toBe(0);
		} finally { other.close(); }
	});

	it("首批摘要尚未返回时断开等待预算的客户端，不影响正在读取的客户端", async () => {
		for (let index = 0; index < concurrency; index++) await store(`长记录 ${index}`, [message("user", "前".repeat(500_000))]);
		const started = Promise.withResolvers<void>();
		const original = fs.createReadStream;
		let opened = 0;
		vi.spyOn(fs, "createReadStream").mockImplementation((...args) => {
			const stream = original(...args);
			if (++opened === concurrency) started.resolve();
			return stream;
		});
		syncBuiltinESMExports();
		const other = host.createClient();
		let finished = false;
		const running = client.query({ query: "searchSessions", id: 1, cwd, text: "长记录" }, null).finally(() => { finished = true; });
		await started.promise;
		const waiting = other.query({ query: "searchSessions", id: 1, cwd, text: "长记录" }, null);
		const rejected = expect(waiting).rejects.toThrow();
		await new Promise<void>((resolve) => setImmediate(resolve));
		other.close();
		await rejected;
		expect(finished).toBe(false);
		expect((await running).hits).toHaveLength(concurrency);
	});

	it("分页搜索期间历史被其他窗口删除，正文扫描跳过消失的文件", async () => {
		const file = await store("旧记录", [message("user", "正文关键词")]);
		const first = await client.query({ query: "searchSessions", id: 1, cwd, text: "正文关键词" }, null);
		expect(first).toMatchObject({ hits: [], total: 1, done: false });
		await fs.promises.rm(file);
		expect(await client.query({ query: "continueSessionSearch", id: 1 }, null)).toMatchObject({ hits: [], done: true });
	});

	it("停止拉取的任务到期后释放，不保留后台扫描", async () => {
		await store("正文", [message("user", "关键词")]);
		vi.useFakeTimers();
		try {
			await client.query({ query: "searchSessions", id: 1, cwd, text: "关键词" }, null);
			await vi.advanceTimersByTimeAsync(60_000);
			await expect(client.query({ query: "continueSessionSearch", id: 1 }, null)).rejects.toThrow("搜索任务已结束");
		} finally { vi.useRealTimers(); }
	});

	it("等待共享文件预算的任务可以立即取消，不等待其他查询结束", async () => {
		for (let index = 0; index < concurrency; index++) await store(`长记录 ${index}`, [message("user", "前".repeat(500_000))]);
		const other = host.createClient();
		await client.query({ query: "searchSessions", id: 1, cwd, text: "不存在" }, null);
		await other.query({ query: "searchSessions", id: 2, cwd, text: "不存在" }, null);
		let finished = false;
		const running = client.query({ query: "continueSessionSearch", id: 1 }, null).finally(() => { finished = true; });
		const waiting = other.query({ query: "continueSessionSearch", id: 2 }, null);
		const rejected = expect(waiting).rejects.toThrow();
		await other.dispatch({ action: "cancelSessionSearch", id: 2 }, null);
		await rejected;
		expect(finished).toBe(false);
		await running;
		await client.dispatch({ action: "cancelSessionSearch", id: 1 }, null);
	});

	it("断开客户端取消在途扫描，其他客户端的任务仍然可继续", async () => {
		await store("长记录", [message("user", "前".repeat(500_000) + "目标")]);
		const other = host.createClient();
		await client.query({ query: "searchSessions", id: 1, cwd, text: "不存在" }, null);
		await other.query({ query: "searchSessions", id: 2, cwd, text: "目标" }, null);
		const pending = client.query({ query: "continueSessionSearch", id: 1 }, null);
		const rejected = expect(pending).rejects.toThrow();
		client.close();
		await rejected;
		expect((await other.query({ query: "continueSessionSearch", id: 2 }, null)).hits).toHaveLength(1);
	});

	it("新搜索替换在途任务，迟到的取消请求不影响新搜索", async () => {
		await store("正文", [message("user", "前".repeat(500_000) + "结束关键词")]);
		await client.query({ query: "searchSessions", id: 1, cwd, text: "不存在" }, null);
		const cancelled = client.query({ query: "continueSessionSearch", id: 1 }, null);
		const cancelledResult = expect(cancelled).rejects.toThrow();
		await new Promise<void>((resolve) => setImmediate(resolve));
		await client.query({ query: "searchSessions", id: 2, cwd, text: "结束关键词" }, null);
		await cancelledResult;
		await client.dispatch({ action: "cancelSessionSearch", id: 1 }, null);
		expect((await client.query({ query: "continueSessionSearch", id: 2 }, null)).hits).toHaveLength(1);
	});

	it("首批返回前连续启动搜索，只保留最后一个任务", async () => {
		await store("正文", [message("user", "目标")]);
		const first = client.query({ query: "searchSessions", id: 1, cwd, text: "旧查询" }, null);
		const rejected = expect(first).rejects.toThrow();
		await client.query({ query: "searchSessions", id: 2, cwd, text: "目标" }, null);
		await rejected;
		expect((await client.query({ query: "continueSessionSearch", id: 2 }, null)).hits).toHaveLength(1);
	});

	it("启动晚于取消或新搜索时不再占用扫描，重新连接后可从头编号", async () => {
		await store("正文", [message("user", "目标")]);
		const start = (id: number) => client.query({ query: "searchSessions", id, cwd, text: "目标" }, null);
		const connection = client.connect(() => {});
		await client.dispatch({ action: "cancelSessionSearch", id: 1 }, null);
		await expect(start(1)).rejects.toThrow("搜索任务已结束");
		await start(3);
		await expect(start(2)).rejects.toThrow("搜索任务已结束");
		expect((await client.query({ query: "continueSessionSearch", id: 3 }, null)).hits).toHaveLength(1);
		await start(4);
		connection.close();
		client.connect(() => {});
		await expect(start(1)).resolves.toMatchObject({ done: false });
		expect((await client.query({ query: "continueSessionSearch", id: 1 }, null)).hits).toHaveLength(1);
	});

	it("空目录和恰好满批的标题结果直接完成，不要求拉取空尾页", async () => {
		expect(await client.query({ query: "searchSessions", id: 1, cwd, text: "标题" }, null)).toMatchObject({ hits: [], scanned: 0, total: 0, done: true });
		for (let index = 0; index < 32; index++) await store(`标题 ${index}`, []);
		const page = await client.query({ query: "searchSessions", id: 2, cwd, text: "标题" }, null);
		expect(page.hits).toHaveLength(32);
		expect(page).toMatchObject({ scanned: 32, total: 32, done: true });
	});

	it("标题恰好满批且还有正文待查时，下一批直接扫描正文", async () => {
		for (let index = 0; index < 32; index++) await store(`标题 ${index}`, []);
		const file = await store("其他会话", [message("user", "正文包含标题")]);
		const first = await client.query({ query: "searchSessions", id: 1, cwd, text: "标题" }, null);
		expect(first).toMatchObject({ scanned: 32, total: 33, done: false });
		const next = await client.query({ query: "continueSessionSearch", id: 1 }, null);
		expect(next).toMatchObject({ hits: [{ path: file, source: "user" }], scanned: 33, done: true });
	});
});
