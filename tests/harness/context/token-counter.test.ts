import { afterEach, expect, it, vi } from "vitest";
import { countTextTokens, countTextTokensSync } from "../../../src/harness/context/token-counter.ts";

afterEach(() => { vi.restoreAllMocks(); });

it.each(["http://127.0.0.1:8000", "http://192.168.1.20:8000/proxy", "http://[::1]:8000"])(
	"统计用 %s 的本地 tokenizer，同一段正文只请求一次，同步预算不发请求",
	async base => {
		const request = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ tokens: [1, 2, 3, 4] }));
		const scope = { baseUrl: base + "/v1", modelId: "local", signal: new AbortController().signal };
		expect(countTextTokensSync("hello world", scope)).toMatchObject({ tokens: 2, confidence: "low" });
		expect(request).not.toHaveBeenCalled();
		const count = await countTextTokens("hello world", scope);
		expect(count).toMatchObject({ tokens: 4, method: "remote_tokenize" });
		expect(await countTextTokens("hello world", scope)).toEqual(count);
		expect(request).toHaveBeenCalledOnce();
		expect(request).toHaveBeenCalledWith(base + "/tokenize", expect.objectContaining({ method: "POST" }));
	},
);

it("公网模型直接使用本地 BPE 估算，正文不会另发给提供方", async () => {
	const request = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("意外请求"));
	const scope = { modelId: "deepseek-chat", baseUrl: "https://api.deepseek.com/v1", signal: new AbortController().signal };
	const result = await countTextTokens("abc中文", scope);
	expect(result).toMatchObject({ method: "o200k_base", confidence: "low" });
	expect(result).toEqual(countTextTokensSync("abc中文", scope));
	expect(request).not.toHaveBeenCalled();
});

it("面板关闭取消计数，重开后同一服务仍可用，换模型重新计数", async () => {
	const controller = new AbortController();
	vi.spyOn(globalThis, "fetch")
		.mockImplementationOnce((_, init) => new Promise((_, reject) => {
			init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
		}))
		.mockResolvedValueOnce(Response.json({ count: 42 }))
		.mockResolvedValueOnce(Response.json({ count: 7 }));
	const scope = { baseUrl: "http://127.0.0.1:8001/v1", modelId: "first", signal: new AbortController().signal };
	const pending = countTextTokens("相同正文", { ...scope, signal: controller.signal });
	controller.abort();
	await expect(pending).rejects.toMatchObject({ name: "AbortError" });
	expect(await countTextTokens("相同正文", scope)).toMatchObject({ tokens: 42 });
	expect(await countTextTokens("相同正文", { ...scope, modelId: "second" })).toMatchObject({ tokens: 7 });
});
