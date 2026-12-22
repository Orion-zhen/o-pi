import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { WorkspaceModels } from "../../../src/harness/models/workspace-models.ts";
import { vi } from "vitest";

export function providerConfig(overrides: Record<string, unknown> = {}, providerId = "gateway"): Record<string, unknown> {
	return {
		baseUrl: `https://${providerId}.example.test/v1`, api: "openai-completions",
		apiKey: "fixture", models: [{ id: "m" }], ...overrides,
	};
}

export async function fixtureModels(dir: string) {
	const runtime = new WorkspaceModels(dir, (_config, error) => { if (error) throw new Error(error); });
	await runtime.reload(new AbortController().signal);
	return runtime;
}

export async function saveModelService(dir: string, provider: Record<string, unknown>, providerId = "gateway") {
	await writeFile(path.join(dir, "models.json"), JSON.stringify({ providers: { [providerId]: provider } }), { mode: 0o600 });
}

export async function loadProvider(dir: string, overrides: Record<string, unknown>, providerId = "gateway") {
	await saveModelService(dir, providerConfig(overrides, providerId), providerId);
	const runtime = await fixtureModels(dir);
	const error = runtime.getError();
	if (error) throw new Error(error);
	const provider = runtime.collection.getProvider(providerId);
	if (!provider) throw new Error("provider missing");
	return { provider, runtime };
}

export function captureModelRequests() {
	const requests: { url: string; headers: Headers; body: unknown }[] = [];
	vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		requests.push({ url: String(input), headers: new Headers(init?.headers), body: init?.body && JSON.parse(String(init.body)) });
		return Response.json({ error: { message: "stop after payload", code: 400, status: "INVALID_ARGUMENT" } }, { status: 400 });
	});
	return requests;
}

/** 捕获原生会话请求，校验界面展示和消息转换。 */
export async function capturePayload(
	{ provider, runtime }: Awaited<ReturnType<typeof loadProvider>>,
	options: ModelsSimpleStreamOptions = {},
): Promise<unknown> {
	const model = runtime.getModel(provider.id, "m");
	if (!model) throw new Error("缺少测试模型");
	const requests = captureModelRequests();
	await runtime.stream(model, { messages: [{ role: "user", content: "test", timestamp: 0 }] }, options).result();
	if (!requests[0]) throw new Error("request was not sent");
	return requests[0].body;
}
