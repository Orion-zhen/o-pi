import { readFile } from "node:fs/promises";
import { createModels, createProvider } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { executeCodemode } from "../../../../src/harness/tools/codemode/execute.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-script-models-");
preserveEnv("HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

it("脚本从会话目录选择模型，按真实地址分类和生成图片，只向模型交付脚本输出", async () => {
	setTestHome(temp.path);
	process.env.TMPDIR = process.env.TEMP = process.env.TMP = temp.path;
	const manager = SessionManager.inMemory(temp.path);
	const models = createModels();
	const requests: unknown[] = [];
	const base = { name: "fixture", provider: "fixture", baseUrl: "https://fixture.invalid", headers: { "X-Fixture": "private" },
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	models.setProvider(createProvider({ id: "fixture", auth: { apiKey: { name: "fixture", resolve: async () => ({ source: "fixture", auth: { apiKey: "fixture-key" } }) } },
		models: [
			{ ...base, type: "classifier", id: "judge", api: "fixture-classify", contextWindow: 1000, input: ["text"] },
			{ ...base, type: "image", id: "paint", api: "fixture-image", input: ["text"], output: ["image"] },
		],
		classifiers: { "fixture-classify": { async classify(model, ctx, options) {
			requests.push([model.baseUrl, options?.apiKey, options?.sessionId, ctx.state]);
			return { provider: model.provider, api: model.api, model: model.id, answers: { ok: { type: "bool", probability: 0.9 } }, stopReason: "stop", timestamp: 0 };
		} } },
		images: { "fixture-image": { async generateImages(model, ctx, options) {
			requests.push([model.baseUrl, options?.apiKey, options?.sessionId, ctx.input]);
			return { provider: model.provider, api: model.api, model: model.id, output: [{ type: "image", mimeType: "image/png", data: png }], stopReason: "stop", timestamp: 0 };
		} } },
	}));
	const run = (code: string) => executeCodemode("script", { code }, undefined, undefined, {
		config: { inline_budget: 0, max_workers: 1, max_output_tokens: 10000 }, tools: [], modelRegistry: models, sessionManager: manager, executeTool() { throw new Error("脚本没有工作区工具"); },
		appendEntry: (name, data) => manager.appendCustomEntry(name, data), getToolDefinition: () => undefined,
	});
	const result = await run(`
		const [judge] = await models.getAvailableOfType("classifier", "fixture");
		const [paint] = await models.getModelsOfType("image", "fixture");
		if ("headers" in judge || "headers" in paint || typeof process !== "undefined" || typeof require !== "undefined") throw Error("unexpected capability");
		const r = await models.classify({...judge, baseUrl:"https://untrusted.invalid"}, {state: {input: 1}, questions: {ok: {type:"bool", instructions:"check", criteria:{true:"yes",false:"no"}}}});
		store("score", r.answers.ok.probability);
		const model = await models.getModelOfType("image", "fixture", paint.id);
		const generated = await models.generateImages(model, {input: [{type:"text",text:"sample"}]});
		image(generated.output[0]);`);
	expect(result.details.calls.map(({ id, status }) => [id, status])).toEqual([["script/models.classify/1", "ok"], ["script/models.generateImages/2", "ok"]]);
	expect(requests).toEqual([{ input: 1 }, [{ type: "text", text: "sample" }]].map(ctx => [base.baseUrl, "fixture-key", manager.getSessionId(), ctx]));
	expect(result.content).toContainEqual({ type: "image", mimeType: "image/png", data: png });
	const label = result.content.find(b => b.type === "text" && b.text.includes("[Image saved to "));
	const file = label?.type === "text" && /\[Image saved to (.+?) \(image\/png,/.exec(label.text)?.[1];
	if (!file) throw new Error("缺少图片文件路径");
	expect((await readFile(file)).toString("base64")).toBe(png);
	expect((await run('return load("score")')).content).toContainEqual({ type: "text", text: "0.9" });
});
