import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createProvider } from "@earendil-works/pi-ai";
import { expect, it, onTestFinished } from "vitest";
import { summarizeSessionUsage } from "../../../../src/harness/observability/stats/usage.ts";
import { openTestSession } from "../../../helpers/session.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { configureModel } from "../../../helpers/model-fixture.ts";
import { SessionManager } from "../../../../src/harness/session/history/manager.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-script-models-");
preserveEnv("HOME", "USERPROFILE", "TMPDIR", "TMP", "TEMP", "PI_OFFLINE", "PI_CODING_AGENT_DIR");
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

it("脚本按注册的地址分类和生成图片，恢复会话后只计一次工具用量", async () => {
	setTestHome(temp.path);
	process.env.TMPDIR = process.env.TEMP = process.env.TMP = temp.path;
	process.env.PI_OFFLINE = "1";
	const agent = process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
	let code = `
		const [judge] = await models.getAvailableOfType("classifier", "fixture");
		const r = await models.classify(judge, {state: {input: 1}, questions: {ok: {type:"bool", instructions:"check", criteria:{true:"yes",false:"no"}}}});
		store("score", r.answers.ok.probability);
		const model = await models.getModelOfType("image", "fixture", "paint");
		const generated = await models.generateImages(model, {input: [{type:"text",text:"sample"}]});
		image(generated.output[0]);`;
	const chat = await startModelServer(req => req.messages.at(-1)?.role === "user"
		? { tool: "codemode", args: { code } } : { text: "done" });
	onTestFinished(() => chat.close());
	await configureModel(agent, chat.url, "chat", { settings: { default_tools: ["codemode"] } });
	for (const config of ["auto-title", "discord-presence"]) await writeFile(join(agent, "configs", `${config}.jsonc`), '{"enabled":false}');
	const requests: unknown[] = [];
	const base = { name: "fixture", provider: "fixture", baseUrl: "https://fixture.invalid",
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
	const usage = (input: number, output: number, total: number) => ({
		input, output, cacheRead: 0, cacheWrite: 0, totalTokens: input + output, cost: { ...base.cost, total, totalFromProvider: true },
	});
	const provider = createProvider({ id: "fixture", auth: { apiKey: { name: "fixture", resolve: async () => ({ source: "fixture", auth: { apiKey: "fixture-key" } }) } },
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
	});
	const manager = SessionManager.create(temp.path);
	const runtime = await openTestSession(manager);
	try {
		runtime.session.modelRuntime.collection.setProvider(provider);
		await runtime.session.prompt("保存分类分数并生成示例图片", "followUp");
	} finally { await runtime.dispose(); }
	expect(requests).toEqual([{ input: 1 }, [{ type: "text", text: "sample" }]].map(ctx => [base.baseUrl, "fixture-key", manager.getSessionId(), ctx]));
	const restored = SessionManager.open(manager.getSessionFile());
	const result = restored.buildSessionProjection().messages.findLast(m => m.role === "toolResult");
	expect(result?.content).toContainEqual({ type: "image", mimeType: "image/png", data: png });
	const label = result?.content.find(b => b.type === "text" && b.text.includes("[Image saved to "));
	const file = label?.type === "text" && /\[Image saved to (.+?) \(image\/png,/.exec(label.text)?.[1];
	if (!file) throw new Error("缺少图片文件路径");
	expect((await readFile(file)).toString("base64")).toBe(png);
	code = 'return load("score")';
	const resumed = await openTestSession(restored);
	try {
		expect(summarizeSessionUsage(restored.getEntries(), resumed.session.modelRuntime).usage).toMatchObject({ totalObservedTokens: 131, imageOutputTokens: 100, costUsd: 0.05 });
		await resumed.session.prompt("读取保存的分数", "followUp");
	} finally { await resumed.dispose(); }
	expect(chat.requests.at(-1)?.messages.findLast(m => m.role === "tool")?.content).toContain("0.9");
});
