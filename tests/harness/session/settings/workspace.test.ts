import { modelRequestOptions } from "../../../../src/harness/models/requests/options.ts";
import { parse } from "jsonc-parser";
import { lockSync } from "proper-lockfile";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "../../../../src/harness/workspace/trust/store.ts";
import { hasRemoteSessionResources } from "../../../../src/harness/workspace/trust/remote.ts";
import { writeConfigs } from "../../../helpers/configs.ts";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/config/loader.ts";
import type { SessionPreferences } from "../../../../src/harness/session/settings/types.ts";
import { initialToolNames } from "../../../../src/harness/tools/defaults/config.ts";
import { WorkspaceSettings } from "../../../../src/harness/session/settings/workspace.ts";
import { preserveEnv, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-settings-");
preserveEnv("PI_CODING_AGENT_DIR");

it("信任写入遵守已有文件锁，读取失败释放锁，修复后保留未修改的决定", async () => {
	const store = new ProjectTrustStore(temp.path);
	const file = join(temp.path, "trust.json");
	const first = join(temp.path, "a"), second = join(temp.path, "b");
	const trust = () => store.setMany([{ path: first, decision: true }]);
	const original = JSON.stringify({ [second]: null });
	await writeFile(file, original);
	const release = lockSync(temp.path, { realpath: false, lockfilePath: `${file}.lock` });
	try {
		expect(trust).toThrowError(expect.objectContaining({ code: "ELOCKED" }));
		expect(await readFile(file, "utf8")).toBe(original);
	} finally { release(); }
	await writeFile(file, '{"invalid":1}');
	expect(trust).toThrow("Invalid trust store");
	await writeFile(file, original);
	trust();
	expect(await readFile(file, "utf8")).toBe(`${JSON.stringify({ [first]: true, [second]: null }, null, 2)}\n`);
});

it("按原始模型标识合并项目压缩预算，保存默认模型使用下划线字段", async () => {
	const agent = process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
	await writeConfigs(agent, { session: { compaction: { reserve_tokens: 1200, keep_recent_tokens: 800 } } });
	await writeConfigs(join(temp.path, ".pi"), { session: {
		compaction: { model_overrides: { "myProvider/model-A": { reserve_tokens: 900 } } },
	} });
	const settings = new WorkspaceSettings(temp.path, true);
	expect(settings.getCompactionSettings({ provider: "myProvider", id: "model-A" })).toMatchObject({ reserveTokens: 900, keepRecentTokens: 800 });
	const level = settings.model.defaults.default_thinking_level === "low" ? "high" : "low";
	settings.setDefaultModel("myProvider", "model-A", level);
	expect(parse(await readFile(join(agent, "configs/model.jsonc"), "utf8"))).toEqual({
		default_provider: "myProvider", default_model: "model-A", default_thinking_level: level,
	});
});

it("分层配置使用秒，传给 SDK 的请求和重试参数只转换一次", async () => {
	const agent = process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
	await writeConfigs(agent, { model: {
		http_idle_timeout_seconds: 1.001, websocket_connect_timeout_seconds: 0.125,
		retry: { base_delay_seconds: 0.15, max_agent_delay_seconds: 3.5 },
	} });
	await writeConfigs(join(temp.path, ".pi"), { model: {
		retry: { provider: { timeout_seconds: 0.75, max_retry_delay_seconds: 0, max_retries: 1 } },
	} });
	const settings = new WorkspaceSettings(temp.path, false);
	expect(modelRequestOptions(settings.model.value)).toEqual({ timeoutMs: 1001, websocketConnectTimeoutMs: 125 });
	expect(settings.getRetrySettings()).toMatchObject({ baseDelayMs: 150, maxAgentDelayMs: 3500 });
	settings.reload(true);
	expect(modelRequestOptions(settings.model.value)).toEqual({ timeoutMs: 750, websocketConnectTimeoutMs: 125, maxRetryDelayMs: 0, maxRetries: 1 });
	expect(modelRequestOptions(settings.model.value, { timeoutMs: 50, websocketConnectTimeoutMs: 10, maxRetryDelayMs: 12 }))
		.toMatchObject({ timeoutMs: 50, websocketConnectTimeoutMs: 10, maxRetryDelayMs: 12 });
});

it("受信任的工作区只从自身根目录加载工具设置", async () => {
	const agent = process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
	const workspace = join(temp.path, "work");
	await mkdir(workspace);
	await writeConfigs(agent, { tools: { default_tools: ["read"] } });
	await writeConfigs(join(temp.path, ".pi"), { tools: { default_tools: ["write"] } });
	const settings = new WorkspaceSettings(workspace, true);
	expect(settings.tools.value.default_tools).toEqual(["read"]);
	await writeConfigs(join(workspace, ".pi"), { tools: { default_tools: ["grep"] } });
	settings.reload();
	expect(settings.tools.value.default_tools).toEqual(["grep"]);
});

it("信任决定控制项目覆盖，两次会话修改个人设置时保留另一方写入的嵌套字段", async () => {
	process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
	const work = join(temp.path, "work"), file = join(process.env.PI_CODING_AGENT_DIR, "configs/session.jsonc");
	await writeConfigs(process.env.PI_CODING_AGENT_DIR, { resources: { default_project_trust: "ask" } });
	const { block_images, auto_resize } = readDefaultJsoncConfigSync<SessionPreferences>(CONFIG_DEFINITIONS.session).images;
	await writeFile(file, `{ // 用户设置\n "cache_warming":"off", "images":{"auto_resize":${!auto_resize}}, }`);
	await writeConfigs(join(work, ".pi"), {
		resources: { default_project_trust: "always" }, session: { cache_warming: "idle", images: { block_images: !block_images } },
	});
	expect(hasTrustRequiringProjectResources(work)).toBe(true);
	const settings = new WorkspaceSettings(work, false), other = new WorkspaceSettings(work, false);
	expect(settings.session.value.images.block_images).toBe(block_images);
	settings.reload(true);
	expect(settings.session.value.images.block_images).toBe(!block_images);
	expect(settings.session.value.images.auto_resize).toBe(!auto_resize);
	expect(settings.session.global.cache_warming).toBe("off");
	expect(settings.resources.global.default_project_trust).toBe("ask");
	settings.reload(false);
	expect(settings.session.value.images.block_images).toBe(block_images);
	settings.session.save([[["images", "block_images"], !block_images]]);
	other.session.save([[["images", "auto_resize"], auto_resize]]);
	const text = await readFile(file, "utf8");
	expect(text).toContain("// 用户设置");
	expect(parse(text)).toEqual({ images: { block_images: !block_images }, cache_warming: "off" });
	await settings.reload();
	expect(settings.session.value.images.auto_resize).toBe(auto_resize);
});

it("Pi 的用户和项目信息均不参与 opi 配置和信任判断", async () => {
	const agent = process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
	const project = join(temp.path, ".pi");
	await mkdir(agent);
	await mkdir(project);
	await writeFile(join(agent, "settings.json"), "{invalid");
	const { block_images, auto_resize } = readDefaultJsoncConfigSync<SessionPreferences>(CONFIG_DEFINITIONS.session).images;
	await writeFile(join(project, "settings.json"), JSON.stringify({ images: { block_images: !block_images } }));
	const settings = new WorkspaceSettings(temp.path, true);
	expect(settings.session.value.images.block_images).toBe(block_images);
	expect(hasTrustRequiringProjectResources(temp.path)).toBe(false);
	expect(hasRemoteSessionResources(temp.path, "worker")).toBe(false);
	settings.session.save([[["images", "auto_resize"], !auto_resize]]);
	expect(await readFile(join(agent, "settings.json"), "utf8")).toBe("{invalid");
	expect(new WorkspaceSettings(temp.path, true).session.value.images.auto_resize).toBe(!auto_resize);
});

it("全局空工具列表上叠加项目增量，不重新启用全部工具；项目不能关闭用户提醒", async () => {
	const agent = process.env.PI_CODING_AGENT_DIR = join(temp.path, "agent");
	await writeConfigs(agent, { tools: { default_tools: [] }, notices: { approval: { enabled: true } } });
	await writeConfigs(join(temp.path, ".pi"), { tools: { default_tools: ["+codemode"] }, notices: { approval: { enabled: false } } });
	const settings = new WorkspaceSettings(temp.path, true);
	expect(initialToolNames(settings.tools, process.platform, false).filter(name => name !== "tool_search")).toEqual(["codemode"]);
	expect(settings.notices.approval.enabled).toBe(true);
});
