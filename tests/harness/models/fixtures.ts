import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { WorkspaceModels } from "../../../src/harness/models/workspace-models.ts";
import { SessionModelConfig } from "../../../src/harness/models/config/session-config.ts";
import { vi } from "vitest";

export function providerConfig(overrides: Record<string, unknown> = {}, providerId = "gateway"): Record<string, unknown> {
	return {
		baseUrl: `https://${providerId}.example.test/v1`, api: "openai-completions",
		apiKey: "fixture", models: [{ id: "m" }], ...overrides,
	};
}

export async function fixtureModels(dir: string) {
	const config = new SessionModelConfig((_config, error) => { if (error) throw new Error(error); });
	await config.reload();
	const runtime = new WorkspaceModels(dir, config);
	runtime.configureProviders();
	return runtime;
}

export async function loadProvider(dir: string, overrides: Record<string, unknown> = {}, providerId = "gateway") {
	await writeFile(path.join(dir, "models.json"), JSON.stringify({ providers: { [providerId]: providerConfig(overrides, providerId) } }), { mode: 0o600 });
	const runtime = await fixtureModels(dir);
	const error = runtime.getError();
	if (error) throw new Error(error);
	const provider = runtime.getProvider(providerId);
	if (!provider) throw new Error("provider missing");
	return { provider, runtime };
}

/** 捕获原生会话请求，校验界面展示和消息转换。 */
export async function capturePayload(
	{ provider, runtime }: Awaited<ReturnType<typeof loadProvider>>,
	options: ModelsSimpleStreamOptions = {},
): Promise<unknown> {
	const model = runtime.getModel(provider.id, "m");
	if (!model) throw new Error("缺少测试模型");
	let payload: unknown;
	vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
		payload = JSON.parse(String(init?.body));
		return new Response('{"error":"stop after payload"}', { status: 400 });
	});
	await runtime.stream(model, { messages: [{ role: "user", content: "test", timestamp: 0 }] }, options).result();
	if (payload === undefined) throw new Error("request was not sent");
	return payload;
}
