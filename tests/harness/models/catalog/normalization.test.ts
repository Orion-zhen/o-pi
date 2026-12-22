import { expect, it } from "vitest";
import { loadProvider } from "../fixtures.ts";
import { useModelServicesTestSetup } from "../test-support.ts";

const temp = useModelServicesTestSetup();

it("省略聊天类型时，校验错误指向实际字段", async () => {
	await expect(loadProvider(temp.path, { models: [{ id: "m", maxTokens: 0 }] })).rejects.toThrow("/models/0/maxTokens");
});

it.each([
	["服务请求体覆盖消息", { extraBody: { messages: [] } }],
	["模型删除消息", { models: [{ id: "m", dropParams: ["messages"] }] }],
	["覆盖层删除工具", { modelOverrides: { m: { dropParams: ["tools"] } } }],
	["默认与显式聊天类型重复", { models: [{ id: "m" }, { id: "m", type: "chat" }] }],
	["未知服务协议", { api: "typo", models: [] }],
	["未知模型协议", { models: [{ id: "m", api: "typo" }] }],
	["未知模型类型", { models: [{ id: "m", type: "audio" }] }],
	["分类模型缺少上下文窗口", { models: [{ id: "m", type: "classifier", api: "pi-decision" }] }],
	["分类覆盖项使用无效兼容设置", { classifierModelOverrides: { m: { compat: { imageInput: "files" } } } }],
	["图片模型未声明图片输出", { models: [{ id: "m", type: "image", api: "pi-image", output: ["text"] }] }],
	["图片模型沿用服务的聊天协议", { models: [{ id: "m", type: "image" }] }],
	["无效默认思考等级", { models: [{ id: "m", defaultThinkingLevel: "turbo" }] }],
])("加载配置时拒绝%s，不泄露密钥", async (_name, overrides) => {
	const result = loadProvider(temp.path, { apiKey: "sk-secret", ...overrides });
	await expect(result).rejects.toThrow();
	await expect(result).rejects.not.toThrow("sk-secret");
});
