import { mkdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleGuiRequest } from "../../../src/gui/backend/request.ts";
import { AppHost } from "../../../src/host/app-host.ts";
import { preserveEnv, setTestHome, useTempDir } from "../../helpers/lifecycle.ts";
import { configureModel } from "../../helpers/model-fixture.ts";

const temp = useTempDir("opi-gui-request-");
preserveEnv("HOME", "USERPROFILE", "PI_CODING_AGENT_DIR", "PI_OFFLINE");
let client: ReturnType<AppHost["createClient"]>;
let agentDir: string;
beforeEach(() => {
	setTestHome(temp.path);
	process.env.PI_OFFLINE = "1";
	agentDir = path.join(temp.path, "agent");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	client = new AppHost().createClient();
});
afterEach(async () => { await client.host.dispose(); vi.restoreAllMocks(); });

it("图片附件可超过八张", async () => {
	const dispatch = vi.spyOn(client, "dispatch").mockResolvedValue(undefined);
	const images = Array.from({ length: 9 }, () => ({ mimeType: "image/png", data: "iVBORw==" }));
	const value = { action: "prompt", text: "", images, files: [], behavior: "steer" };
	await handleGuiRequest(client, "action", { sessionId: "test", value });
	expect(dispatch).toHaveBeenCalledWith(value, "test");
});

it("模块保存协议保留缺失版本，拒绝覆盖外部创建或删除的空文件", async () => {
	const id = "autoTitle";
	const load = () => client.query({ query: "moduleConfig", id }, null);
	const save = (original: string | null) => handleGuiRequest(client, "action", {
		sessionId: null, value: { action: "saveModuleConfig", id, original, content: "{}" },
	});
	const missing = await load();
	await mkdir(path.dirname(missing.path), { recursive: true });
	await writeFile(missing.path, "");
	await expect(save(missing.content)).rejects.toThrow("已被修改");
	const empty = await load();
	expect(empty.content).toBe("");
	await unlink(missing.path);
	await expect(save(empty.content)).rejects.toThrow("已被修改");
	expect((await load()).content).toBeNull();
});

it("草稿可继承模型连接，混合协议只读本地定义，忽略未填完的预算和覆盖项", async () => {
	await configureModel(agentDir, "http://localhost:8080/v1", "local");
	await writeFile(path.join(agentDir, "configs", "discord-presence.jsonc"), '{"enabled":false}');
	await client.host.start(temp.path);
	const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ id: "remote" }] }));
	const first = { id: "first", api: "openai-completions", baseUrl: "https://first.test/v1", contextWindow: 8192, maxTokens: "1." };
	const query = (models: object[]) => handleGuiRequest(client, "query", {
		sessionId: client.selected?.id,
		value: { query: "modelServiceCatalog", provider: "custom", draft: {
			apiKey: "draft", models, modelOverrides: { first: { contextWindow: 4096, input: ["text", "image"] } },
		} },
	});
	expect(await query([first])).toMatchObject({ connection: { status: "connected" }, candidates: [{ id: "remote" }] });
	expect(String(fetch.mock.calls[0]?.[0])).toBe("https://first.test/v1/models");
	const second = { id: "second", api: "anthropic-messages", baseUrl: "https://second.test" };
	expect(await query([first, second])).toMatchObject({
		connection: { status: "catalog" }, candidates: [{ id: "first", contextWindow: 8192, input: ["text"] }, { id: "second" }],
	});
	expect(fetch).toHaveBeenCalledOnce();
});
