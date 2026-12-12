import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { fixtureModels, loadProvider } from "../fixtures.ts";
import { useModelServicesTestSetup } from "../test-support.ts";

const temp = useModelServicesTestSetup();
const online = { allowNetwork: true, providers: ["openai"] };

it("目录刷新在单次超时及 503 后恢复，重开会话可离线读取，未过期不重复请求", async () => {
	const { runtime } = await loadProvider(temp.path, {}, "openai");
	const model = runtime.getModel("openai", "m");
	const cancel = vi.fn();
	const fetch = vi.spyOn(globalThis, "fetch")
		.mockRejectedValue(new Error("不应再次请求目录"))
		.mockImplementationOnce(async (_url, init) => {
			const signal = init?.signal;
			if (!signal) throw new Error("缺少超时信号");
			signal.throwIfAborted();
			return new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
		})
		.mockResolvedValueOnce(new Response(new ReadableStream({ cancel }), { status: 503 }))
		.mockResolvedValueOnce(Response.json([{ ...model, id: "fresh" }], { headers: { "last-modified": "Tue, 01 Jan 2030 00:00:00 GMT" } }));
	const timeout = AbortSignal.timeout;
	vi.spyOn(AbortSignal, "timeout").mockImplementationOnce(() => timeout(15));
	expect((await runtime.refresh(online)).errors.size).toBe(0);
	expect(fetch).toHaveBeenCalledTimes(3);
	expect(cancel).toHaveBeenCalledOnce();
	expect(runtime.getModel("openai", "fresh")).toBeDefined();
	const restored = await fixtureModels(temp.path);
	await restored.refresh({ allowNetwork: false });
	expect(restored.getModel("openai", "fresh")).toBeDefined();
	await restored.refresh(online);
	expect(fetch).toHaveBeenCalledTimes(3);
});

it("外部取消后停止刷新，不再请求目录", async () => {
	const { runtime } = await loadProvider(temp.path, {}, "openai");
	const controller = new AbortController();
	const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
		controller.abort();
		throw controller.signal.reason;
	});
	const result = await runtime.refresh({ ...online, signal: controller.signal });
	expect(result.aborted).toBe(true);
	expect(fetch).toHaveBeenCalledOnce();
});

it("模型目录缓存根结构损坏时保留原文件和内置目录", async () => {
	const { runtime } = await loadProvider(temp.path, {}, "openai");
	const file = join(temp.path, "models-store.json");
	await writeFile(file, "[]");
	const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("不应请求目录"));
	expect((await runtime.refresh(online)).errors.get("openai")?.message).toContain("models-store.json");
	expect(fetch).not.toHaveBeenCalled();
	expect(await readFile(file, "utf8")).toBe("[]");
	expect(runtime.getModels("openai").length).toBeGreaterThan(1);
});

it("仅对临时网络故障有限重试，确定性错误和响应体释放异常直接上报", async () => {
	const { runtime } = await loadProvider(temp.path, {}, "openai");
	const reset = Object.assign(new Error("reset"), { code: "ECONNRESET" });
	const fetch = vi.spyOn(globalThis, "fetch")
		.mockRejectedValueOnce(reset)
		.mockRejectedValue(new TypeError("fetch failed", { cause: reset }));
	expect((await runtime.refresh(online)).errors.has("openai")).toBe(true);
	expect(fetch).toHaveBeenCalledTimes(3);
	const invalid = new TypeError("invalid request");
	fetch.mockClear().mockRejectedValue(invalid);
	expect((await runtime.refresh(online)).errors.get("openai")).toBe(invalid);
	expect(fetch).toHaveBeenCalledOnce();
	const response = new Response(new ReadableStream({ cancel: () => { throw reset; } }), { status: 503 });
	fetch.mockClear().mockResolvedValueOnce(response);
	expect((await runtime.refresh(online)).errors.get("openai")).toBe(reset);
	expect(fetch).toHaveBeenCalledOnce();
});
