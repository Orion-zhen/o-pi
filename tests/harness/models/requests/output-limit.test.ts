import { expect, it } from "vitest";
import { startModelSession } from "../session-fixture.ts";
import { captureModelRequests, providerConfig, saveModelService } from "../fixtures.ts";
import { useModelServicesTestSetup } from "../test-support.ts";

const temp = useModelServicesTestSetup();
const protocols = [
	{ api: "openai-completions", field: "max_completion_tokens", compat: { maxTokensField: "max_completion_tokens" } },
	{ api: "openai-completions", field: "max_tokens", compat: { maxTokensField: "max_tokens" } },
	{ api: "openai-responses", field: "max_output_tokens", compat: {} },
];
const tokenFields = ["max_tokens", "max_completion_tokens", "max_output_tokens"];

it.each(protocols)("$field 留空不发送，重载后应用模型定义及覆盖，清空后恢复不限", async ({ api, field, compat }) => {
	const provider = providerConfig({ api, compat });
	const runtime = await startModelSession(temp.path, provider);
	const requests = captureModelRequests();
	const request = async (expected: number | undefined) => {
		const count = requests.length;
		await runtime.session.prompt("test", "followUp");
		expect(requests).toHaveLength(count + 1);
		const payload = requests.at(-1)?.body;
		if (expected === undefined) for (const key of tokenFields) expect(payload).not.toHaveProperty(key);
		else expect(payload).toHaveProperty(field, expected);
	};
	const reload = async (models: unknown[], modelOverrides: Record<string, unknown> = {}) => {
		await saveModelService(temp.path, { ...provider, models, modelOverrides });
		await runtime.reload();
	};
	try {
		await request(undefined);
		await reload([{ id: "m", maxTokens: 8192 }]);
		await request(8192);
		await reload([{ id: "m", maxTokens: 8192 }], { m: { maxTokens: 4096 } });
		await request(4096);
		await reload([{ id: "m", maxTokens: 8192 }], { m: {} });
		await request(8192);
		await reload([{ id: "m" }]);
		await request(undefined);
	} finally { await runtime.dispose(); }
});
