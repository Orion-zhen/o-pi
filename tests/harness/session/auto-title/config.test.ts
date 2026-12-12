import { writeFile } from "node:fs/promises";
import { beforeEach, describe, expect, it } from "vitest";
import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/workspace/config/loader.ts";
import { loadAutoTitleConfig, type AutoTitleConfig } from "../../../../src/harness/session/auto-title/config.ts";
import { useTestConfigs, preserveEnv, setTestHome, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("opi-auto-title-config-");
const configFile = useTestConfigs();
preserveEnv("HOME", "USERPROFILE");
beforeEach(() => {
	setTestHome(temp.path);
});

describe("自动标题配置", () => {
	const defaults = readDefaultJsoncConfigSync<AutoTitleConfig>(CONFIG_DEFINITIONS.autoTitle);
	it("无覆盖时使用随包配置", async () => {
		expect(await loadAutoTitleConfig()).toEqual(defaults);
	});
	it("用户可以稀疏覆盖开关、模型、消息上限和提示词", async () => {
		const overrides = { model: "local/small", max_messages: 3, system_prompt: "只输出标题。" };
		await writeFile(configFile("auto-title"), JSON.stringify(overrides));
		expect(await loadAutoTitleConfig()).toEqual({ ...defaults, ...overrides });
		const enabled = !defaults.enabled;
		await writeFile(configFile("auto-title"), JSON.stringify({ enabled }));
		expect(await loadAutoTitleConfig()).toEqual({ ...defaults, enabled });
	});
	it.each([
		{ model: { provider: "local", id: "small" } }, { model: "small" },
		{ model: "/small" }, { model: "local/" }, { model: "local/ small" },
		{ model: " local/small" }, { system_prompt: " " }, { unknown: true },
		{ max_messages: 0 }, { max_messages: -1 }, { max_messages: 1.5 }, { max_messages: "5" }, { max_messages: null },
	])("拒绝无效配置 %j", async (value) => {
		await writeFile(configFile("auto-title"), JSON.stringify(value));
		await expect(loadAutoTitleConfig()).rejects.toThrow();
	});
});
