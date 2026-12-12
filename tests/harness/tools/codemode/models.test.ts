import { readFile } from "node:fs/promises";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { summarizeSessionUsage } from "../../../../src/harness/observability/stats/usage.ts";
import { executeCodemode } from "../../../../src/harness/tools/codemode/execute.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-script-models-");
preserveEnv("HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

it("脚本按注册的地址分类和生成图片，恢复会话后只计一次工具用量", async () => {
	setTestHome(temp.path);
	process.env.TMPDIR = process.env.TEMP = process.env.TMP = temp.path;
	const manager = SessionManager.create(temp.path, temp.path);
	const models = createModels();
	const requests: unknown[] = [];
	const base = { name: "fixture", provider: "fixture", baseUrl: "https://fixture.invalid", headers: { "X-Fixture": "private" },
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	const usage = (input: number, output: number, total: number) => ({
		input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { ...base.cost, total, totalFromProvider: true },
	});
	models.setProvider(createProvider({ id: "fixture", auth: { apiKey: { name: "fixture", resolve: async () => ({ source: "fixture", auth: { apiKey: "fixture-key" } }) } },
		models: [
			{ ...base, type: "classifier", id: "judge", api: "fixture-classify", contextWindow: 1000, input: ["text"] },
			{ ...base, type: "image", id: "paint", api: "fixture-image", input: ["text"], output: ["image"] },
		],
		classifiers: { "fixture-classify": { async classify(model, ctx, options) {
			requests.push([model.baseUrl, options?.apiKey, options?.sessionId, ctx.state]);
			return { provider: model.provider, api: model.api, model: model.id, answers: { ok: { type: "bool", probability: 0.9 } },
				usage: usage(20, 1, 0.01), stopReason: "stop", timestamp: Date.now() };
		} } },
		images: { "fixture-image": { async generateImages(model, ctx, options) {
			requests.push([model.baseUrl, options?.apiKey, options?.sessionId, ctx.input]);
			return { provider: model.provider, api: model.api, model: model.id, output: [{ type: "image", mimeType: "image/png", data: png }],
				usage: { ...usage(10, 100, 0.04), imageOutput: 100 }, stopReason: "stop", timestamp: Date.now() };
		} } },
	}));
	const run = async (sessionManager: SessionManager, id: string, code: string) => {
		sessionManager.appendMessage({
			role: "assistant", api: "openai-responses", provider: "openai", model: "gpt-test", usage: usage(100, 200, 0.02),
			content: [{ type: "toolCall", id, name: "codemode", arguments: { code } }], stopReason: "toolUse", timestamp: Date.now(),
		});
		const result = await executeCodemode(id, { code }, undefined, undefined, {
			config: { inline_budget: 0, max_workers: 1, max_output_tokens: 10000 }, tools: [], modelRegistry: models, sessionManager,
			executeTool() { throw new Error("脚本没有工作区工具"); },
			appendEntry: (name, data) => sessionManager.appendCustomEntry(name, data), getToolDefinition: () => undefined,
		});
		sessionManager.appendMessage({
			...result, role: "toolResult", toolCallId: id, toolName: "codemode", isError: result.isError ?? false, timestamp: Date.now(),
			details: { calls: result.details.calls.map(call => ({ ...call })) },
		});
		return result;
	};
	manager.appendMessage({ role: "user", content: "保存分类分数并生成示例图片，然后读取保存的分数。", timestamp: Date.now() });
	const result = await run(manager, "script", `
		const [judge] = await models.getAvailableOfType("classifier", "fixture");
		const [paint] = await models.getModelsOfType("image", "fixture");
		if ("headers" in judge || "headers" in paint || typeof process !== "undefined" || typeof require !== "undefined") throw Error("unexpected capability");
		const r = await models.classify({...judge, baseUrl:"https://untrusted.invalid"}, {state: {input: 1}, questions: {ok: {type:"bool", instructions:"check", criteria:{true:"yes",false:"no"}}}});
		store("score", r.answers.ok.probability);
		const model = await models.getModelOfType("image", "fixture", paint.id);
		const generated = await models.generateImages(model, {input: [{type:"text",text:"sample"}]});
		image(generated.output[0]);`);
	expect(result.details.calls.map(({ id, status }) => [id, status])).toEqual([["script/models.classify/1", "ok"], ["script/models.generateImages/2", "ok"]]);
	expect(result.usage).toMatchObject({ input: 30, output: 101, imageOutput: 100, totalTokens: 131, cost: { total: 0.05 } });
	expect(requests).toEqual([{ input: 1 }, [{ type: "text", text: "sample" }]].map(ctx => [base.baseUrl, "fixture-key", manager.getSessionId(), ctx]));
	expect(result.content).toContainEqual({ type: "image", mimeType: "image/png", data: png });
	const label = result.content.find(b => b.type === "text" && b.text.includes("[Image saved to "));
	const file = label?.type === "text" && /\[Image saved to (.+?) \(image\/png,/.exec(label.text)?.[1];
	if (!file) throw new Error("缺少图片文件路径");
	expect((await readFile(file)).toString("base64")).toBe(png);
	const restored = SessionManager.open(manager.getSessionFile());
	expect(summarizeSessionUsage(restored.getEntries())).toMatchObject({
		byModel: [{ kind: "tool", totalObservedTokens: 131, costUsd: 0.05 }, { kind: "model", costUsd: 0.02 }],
		usage: { totalObservedTokens: 431, imageOutputTokens: 100, costUsd: 0.07, lastTurnTokens: 300 },
	});
	expect((await run(restored, "score", 'return load("score")')).content).toContainEqual({ type: "text", text: "0.9" });
});
