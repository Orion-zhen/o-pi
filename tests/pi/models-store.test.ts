import { getBuiltinModelDataGeneratedAt } from "@earendil-works/pi-ai/providers/all";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { assert, expect, it, vi } from "vitest";
import { saveModelServices } from "../../src/host/config/model-services.ts";
import { fixtureModels } from "../harness/models/fixtures.ts";
import { directions, usePiWorkspace } from "./workspace.ts";

const workspace = usePiWorkspace();

it.each(directions)("models-store.json: $first 刷新目录，$second 离线恢复新增模型", async ({ first, second }) => {
	await saveModelServices(null, JSON.stringify({ providers: { openai: { apiKey: "fixture" } } }));
	const open = {
		Pi: () => ModelRuntime.create({ refreshOnCreate: false }),
		opi: () => fixtureModels(workspace.agentDir),
	};
	const writer = await open[first]();
	const model = (writer instanceof ModelRuntime ? writer : writer.collection).getModels("openai")[0];
	assert(model);
	const entry = { ...model, id: "compat-catalog-model", name: "兼容性测试" };
	const modified = new Date((getBuiltinModelDataGeneratedAt() ?? Date.now()) + 1000);
	using fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("意外的网络请求"))
		.mockResolvedValueOnce(Response.json([entry], { headers: { "last-modified": modified.toUTCString() } }));
	const providers = ["openai"];
	expect((await writer.refresh({ providers, allowNetwork: true })).errors).toEqual(new Map());
	expect(writer.getModel("openai", entry.id)).toMatchObject(entry);
	const reader = await open[second]();
	expect((await reader.refresh({ providers, allowNetwork: false })).errors).toEqual(new Map());
	expect(reader.getModel("openai", entry.id)).toMatchObject(entry);
	expect(fetch).toHaveBeenCalledOnce();
});
