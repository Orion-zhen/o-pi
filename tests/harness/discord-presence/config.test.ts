import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	loadDiscordPresenceConfig,
} from "../../../src/harness/discord-presence/config.ts";
import { preserveEnv, useTempDir } from "../../helpers/lifecycle.ts";
import { configuredProfile } from "./fixtures.ts";

const temp = useTempDir("o-pi-discord-presence-config-");
preserveEnv(
	"PI_DISCORD_PRESENCE_CONFIG",
	"PI_DISCORD_PRESENCE_PROJECT_CONFIG",
	"PI_DISCORD_PRESENCE_PROJECT_ROOT",
);

describe("Discord presence 配置", () => {
	it("支持用户与项目稀疏覆盖", async () => {
		const userConfig = path.join(temp.path, "user.jsonc");
		const projectRoot = path.join(temp.path, "project");
		const projectConfig = path.join(projectRoot, ".pi", "configs", "discord-presence.jsonc");
		await mkdir(path.dirname(projectConfig), { recursive: true });
		await writeFile(userConfig, `{
			"enabled": true,
			"application_id": "123456789012345678",
			"profile": "standard",
			"profiles": { "standard": { "details": { "thinking": "Considering options" } } }
		}`);
		await writeFile(projectConfig, '{ "profile": "minimal", "profiles": { "standard": { "state": "Project state" } } }');
		process.env["PI_DISCORD_PRESENCE_CONFIG"] = userConfig;

		const config = await loadDiscordPresenceConfig(projectRoot);

		expect(config).toMatchObject({
			enabled: true,
			application_id: "123456789012345678",
			profile: { name: "minimal" },
		});
		const standard = configuredProfile(config, "standard");
		expect(standard.details).toEqual({ thinking: "Considering options" });
		expect(standard.state).toBe("Project state");
	});

	it("空 details 替换全部订阅，图片配置仍递归合并", async () => {
		const configPath = path.join(temp.path, "empty-details.jsonc");
		process.env["PI_DISCORD_PRESENCE_CONFIG"] = configPath;
		await writeFile(configPath, JSON.stringify({
			profiles: { standard: { details: {} } },
			assets: { small: { activities: { reading: "custom-read" } } },
		}));
		const config = await loadDiscordPresenceConfig(temp.path);
		expect(configuredProfile(config, "standard").details).toEqual({});
		expect(config.assets.small.activities).toMatchObject({ reading: "custom-read", editing: "editing" });
	});

	it("支持选择用户定义的 profile", async () => {
		const configPath = path.join(temp.path, "custom-profile.jsonc");
		process.env["PI_DISCORD_PRESENCE_CONFIG"] = configPath;
		await writeFile(configPath, `{
			"profile": "focus",
			"profiles": {
				"focus": {
					"details": { "thinking": "憋个大的", "editing": "施工 {file}" },
					"state": "{project}",
					"show_elapsed": true
				}
			}
		}`);

		const config = await loadDiscordPresenceConfig(temp.path);

		expect(config.profile).toEqual({ name: "focus", config: config.profiles.focus });
		expect(configuredProfile(config, "focus")).toMatchObject({
			details: { thinking: "憋个大的", editing: "施工 {file}" },
			state: "{project}",
			show_elapsed: true,
		});
	});

	it("拒绝启用时缺少 Application ID、未知 profile 或未知模板占位符", async () => {
		const configPath = path.join(temp.path, "invalid.jsonc");
		process.env["PI_DISCORD_PRESENCE_CONFIG"] = configPath;
		await writeFile(configPath, '{ "enabled": true, "application_id": "" }');
		await expect(loadDiscordPresenceConfig(temp.path)).rejects.toThrow();

		await writeFile(configPath, '{ "update_interval_ms": 4999 }');
		await expect(loadDiscordPresenceConfig(temp.path)).rejects.toThrow();

		await writeFile(configPath, '{ "retry_interval_ms": 4999 }');
		await expect(loadDiscordPresenceConfig(temp.path)).rejects.toThrow();

		await writeFile(configPath, '{ "profile": "missing" }');
		await expect(loadDiscordPresenceConfig(temp.path)).rejects.toThrow();

		await writeFile(configPath, '{ "profile": "focus", "profiles": { "focus": { "details": {} } } }');
		await expect(loadDiscordPresenceConfig(temp.path)).rejects.toThrow();

		await writeFile(configPath, '{ "profiles": { "minimal": { "state": "{secret}" } } }');
		await expect(loadDiscordPresenceConfig(temp.path)).rejects.toMatchObject({
			message: "Discord presence template contains an unknown placeholder.",
			details: { path: "profiles.minimal.state", placeholder: "secret" },
		});
	});
});

