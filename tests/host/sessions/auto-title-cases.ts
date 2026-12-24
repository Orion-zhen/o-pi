import {
	api, configureTitles, cwd, dispatch, events, host, installProjectExtension, newSession, openSession, renameSession,
	replies, requests, send, setProjectTrust, snapshot, store,
} from "../app-fixture.ts";
import path from "node:path";
import { SessionManager } from "../../../src/harness/session/history/manager.ts";
import { describe, expect, it, vi } from "vitest";
import type { ModelResponse } from "../../helpers/model-server.ts";
import { sessionFile, expectMissing } from "../fixtures.ts";

const generateTitle = (path = sessionFile(host)) => api.global.dispatch({ action: "autoTitleSession", path });
const activity = (file: string) => events.findLast(event => event.type === "activity")?.value.find(session => session.path === file);

describe("手动自动标题", () => {
	it.each([false, true])("重命名历史会话，已加载=%s，不切换当前会话且忽略自动开关", async (loaded) => {
		const file = await store({ name: "原标题" });
		if (loaded) {
			await openSession(file);
			await newSession();
		}
		const current = snapshot().sessionId;
		await generateTitle(file);
		expect(snapshot().sessionId).toBe(current);
		expect(SessionManager.open(file).getSessionName()).toBe("检查文件并写入结果");
		await openSession(file);
		expect(snapshot().name).toBe("检查文件并写入结果");
		expect(snapshot().titleGeneration).toBe("complete");
	});

	it("工具对话取最近五条正文，使用切换后的模型且不修改对话", async () => {
		await configureTitles({ enabled: false, model: null, max_messages: 5 });
		for (const text of ["第一轮", "第二轮", "第三轮"]) {
			await send(text);
		}
		await dispatch({ action: "model", provider: "gui-fixture", id: "second" });
		const before = snapshot();
		await generateTitle();
		expect(requests.at(-1)).toMatchObject({ model: "second", messages: [
			{ role: "system" },
			{ role: "user", content: "<transcript>\nAssistant:\nGUI completed\n\nUser:\n第二轮\n\nAssistant:\nGUI completed\n\nUser:\n第三轮\n\nAssistant:\nGUI completed\n</transcript>" },
		] });
		expect(snapshot()).toMatchObject({ name: "检查文件并写入结果", model: { id: "second" }, messages: before.messages });
	});

	it("导航回旧分支后按配置截取正文，不包含另一分支", async () => {
		await configureTitles({ enabled: false, model: null, max_messages: 2 });
		await send("较早的请求");
		await send("分支前的请求");
		const leaf = snapshot().leafId;
		if (!leaf) throw new Error("缺少分支节点");
		await send("另一分支的请求");
		await dispatch({ action: "navigate", entryId: leaf, summary: { kind: "none" } });
		const before = snapshot();
		await generateTitle();
		expect(requests.at(-1)?.messages.at(-1)?.content).toBe("<transcript>\nUser:\n分支前的请求\n\nAssistant:\nGUI completed\n</transcript>");
		expect(snapshot().messages).toEqual(before.messages);
	});

	it("历史会话等待信任确认时不自动切换，主动打开确认后继续原命名请求", async () => {
		const other = path.join(cwd, "untrusted-project");
		const file = await store({ cwd: other, name: "原标题" });
		const marker = await installProjectExtension(other);
		await setProjectTrust("ask");
		const answer = vi.fn(() => ({ text: "确认后的标题" }));
		replies.title = answer;
		const start = events.length;
		const visibleDialogs = () => events.slice(start).findLast(event => event.type === "dialogs")?.value ?? [];
		const current = snapshot().sessionId;
		const pending = generateTitle(file);
		await expect.poll(() => activity(file)?.state).toBe("waiting");
		expect(snapshot().sessionId).toBe(current);
		expect(visibleDialogs()).toEqual([]);
		expect(answer).not.toHaveBeenCalled();
		await expectMissing(marker);
		const opening = openSession(file);
		await expect.poll(() => visibleDialogs()[0]?.title).toBe(`信任项目：${other}`);
		expect(host.selected?.file).toBe(file);
		const dialog = visibleDialogs()[0];
		if (!dialog) throw new Error("缺少项目信任确认");
		await dispatch({ action: "dialog", id: dialog.id, value: "仅本次信任" });
		await Promise.all([opening, pending]);
		await expectMissing(marker);
		expect(answer).toHaveBeenCalledTimes(1);
		expect(SessionManager.open(file).getSessionName()).toBe("确认后的标题");
		expect(snapshot()).toMatchObject({ name: "确认后的标题", titleGeneration: "complete" });
	});

	it("重载后使用新配置，失败保留原标题并可重新生成", async () => {
		const file = await store({ name: "原标题" });
		await openSession(file);
		await configureTitles({ model: "missing/model", max_messages: 2 });
		await expect(generateTitle(file)).rejects.toThrow("model is unavailable");
		expect(snapshot().name).toBe("原标题");
		expect(snapshot().titleGeneration).toBeNull();
		await configureTitles({ max_messages: 0 });
		await expect(generateTitle(file)).rejects.toThrow("configuration is unavailable");
		expect(snapshot().name).toBe("原标题");
		await configureTitles({ enabled: false, model: null });
		replies.title = () => ({ text: "重新生成的标题" });
		await generateTitle(file);
		expect(snapshot().name).toBe("重新生成的标题");
	});

	it("生成超时报告失败并保留原标题，之后仍可重新生成", async () => {
		const file = await store({ name: "原标题" });
		await openSession(file);
		const started = Promise.withResolvers<void>();
		const reply = Promise.withResolvers<ModelResponse>();
		replies.title = () => { started.resolve(); return reply.promise; };
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		// 原生 AbortSignal.timeout 不受假时钟控制。
		const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
			const controller = new AbortController();
			setTimeout(() => controller.abort(new DOMException("Title request timed out", "TimeoutError")), ms);
			return controller.signal;
		});
		try {
			const result = generateTitle(file).catch((error: unknown) => error);
			await started.promise;
			await vi.advanceTimersByTimeAsync(30_000);
			expect(await result).toMatchObject({ name: "TimeoutError" });
			expect(snapshot().name).toBe("原标题");
			expect(snapshot().titleGeneration).toBeNull();
		} finally {
			timeout.mockRestore();
			vi.useRealTimers();
			reply.resolve({ text: "过期标题" });
		}
		replies.title = () => ({ text: "重试标题" });
		await generateTitle(file);
		expect(snapshot().name).toBe("重试标题");
	});

	async function pendingTitle() {
		const file = await store({ name: "原标题" });
		const reply = Promise.withResolvers<ModelResponse>();
		const answer = vi.fn(() => reply.promise);
		replies.title = answer;
		const pending = generateTitle(file);
		await expect.poll(() => answer.mock.calls.length).toBe(1);
		return { file, reply, pending };
	}

	it("生成期间手动改名不会被结果覆盖，也不会阻塞当前会话", async () => {
		const { file, reply, pending } = await pendingTitle();
		await expect.poll(() => activity(file)?.titleGeneration).toBe("generating");
		await dispatch({ action: "rename", name: "当前会话" });
		await renameSession(file, "手动名称");
		reply.resolve({ text: "过期标题" });
		await pending;
		expect(SessionManager.open(file).getSessionName()).toBe("手动名称");
		expect(snapshot().name).toBe("当前会话");
	});

	it("关闭宿主取消历史会话的在途命名", async () => {
		const { file, reply, pending } = await pendingTitle();
		await host.host.dispose();
		await pending;
		reply.resolve({ text: "过期标题" });
		expect(SessionManager.open(file).getSessionName()).toBe("原标题");
	});
});
