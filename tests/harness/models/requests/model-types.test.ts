import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { writeConfigs } from "../../../helpers/configs.ts";
import { startModelServer } from "../../../helpers/model-server.ts";
import { startModelSession } from "../session-fixture.ts";
import { useModelServicesTestSetup } from "../test-support.ts";

const temp = useModelServicesTestSetup();

it("会话通过 Codemode 调用同名分类和图片模型，按类型应用协议和凭据请求头", async () => {
	const code = `
		const judge = await models.getModelOfType("classifier", "gateway", "m");
		const image = await models.getModelOfType("image", "gateway", "m");
		const result = await models.classify(judge, { state: { prompt: "sunset" }, questions: {
			ok: { type: "bool", instructions: "Can this be drawn?", criteria: { true: "yes", false: "no" } }
		} });
		if (result.answers.ok.probability > 0.5) await models.generateImages(image, { input: [{ type: "text", text: "sunset" }] });`;
	const chat = await startModelServer(req => req.messages.at(-1)?.role === "user" ? { tool: "codemode", args: { code } } : { text: "done" });
	onTestFinished(chat.close);
	await writeConfigs(temp.path, { tools: { default_tools: ["codemode"] } });
	await writeFile(join(temp.path, "auth.json"), JSON.stringify({
		gateway: { type: "api_key", key: "stored", env: { TENANT: "tenant" } },
	}));
	const runtime = await startModelSession(temp.path, {
		api: "openai-completions", baseUrl: chat.url, headers: { "X-Route": "provider" },
		models: [
			{ id: "m", type: "classifier", api: "pi-decision", contextWindow: 1024, headers: { "X-Route": "judge" } },
			{ id: "m", type: "image", api: "pi-image", headers: { "X-Route": "image-$TENANT" } },
			{ id: "m", headers: { "X-Route": "chat" } },
		],
		classifierModelOverrides: { m: { headers: { "x-route": "classifier-$TENANT" } } },
	});
	onTestFinished(runtime.dispose);
	const send = globalThis.fetch;
	const requests: [string, string | null, string | null][] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
		const endpoint = String(url);
		if (endpoint === `${chat.url}/chat/completions`) return send(url, init);
		const headers = new Headers(init?.headers);
		requests.push([endpoint, headers.get("authorization"), headers.get("x-route")]);
		return Response.json(endpoint.endsWith("/decision") ? { answers: { ok: { type: "bool", probability: 1 } } }
			: { output: [{ type: "image", data: "YQ==", mimeType: "image/png" }] });
	});
	await runtime.session.prompt("判断提示词是否适合绘图，适合就画一张日落", "followUp");
	expect(requests).toEqual([
		[`${chat.url}/decision`, "Bearer stored", "classifier-tenant"],
		[`${chat.url}/image`, "Bearer stored", "image-tenant"],
	]);
});
