import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { loadDiscordPresenceConfig } from "../../../../src/harness/integrations/discord-presence/config.ts";
import { useTestConfigs, useTempDir } from "../../../helpers/lifecycle.ts";

const temp = useTempDir("o-pi-discord-presence-config-");
const configFile = useTestConfigs();
const configure = (value: object) => writeFile(configFile("discord-presence"), JSON.stringify(value));

it("项目切换到用户自定义档位，覆盖状态文本并保留订阅", async () => {
	const details = { thinking: "正在思考", editing: "修改 {file}" };
	await configure({
		enabled: true, application_id: "123456789012345678",
		profiles: { focus: { details, state: "{project}", show_elapsed: true } },
	});
	const directory = path.join(temp.path, ".pi", "configs");
	await mkdir(directory, { recursive: true });
	await writeFile(path.join(directory, "discord-presence.jsonc"), '{ "profile": "focus", "profiles": { "focus": { "state": "Project state" } } }');
	expect(await loadDiscordPresenceConfig(temp.path)).toMatchObject({
		enabled: true, application_id: "123456789012345678",
		profile: { name: "focus", config: { details, state: "Project state", show_elapsed: true } },
	});
});

it("空 details 替换全部订阅，图片配置仍递归合并", async () => {
	const defaults = await loadDiscordPresenceConfig(temp.path);
	await configure({
		profiles: { standard: { details: {} } },
		assets: { small: { activities: { reading: "custom-read" } } },
	});
	const config = await loadDiscordPresenceConfig(temp.path);
	expect(config.profile.config.details).toEqual({});
	expect(config.assets.small.activities).toEqual({ ...defaults.assets.small.activities, reading: "custom-read" });
});

it.each([
	{ enabled: true, application_id: "" }, { update_interval_seconds: 4 }, { retry_interval_seconds: 4 },
	{ profile: "missing" }, { profile: "focus", profiles: { focus: { details: {} } } },
])("拒绝无效的 Discord 配置 %j", async value => {
	await configure(value);
	await expect(loadDiscordPresenceConfig(temp.path)).rejects.toThrow();
});

it("指出未知占位符所在的档位和字段", async () => {
	await configure({ profiles: { minimal: { state: "{secret}" } } });
	await expect(loadDiscordPresenceConfig(temp.path)).rejects.toMatchObject({
		details: { path: "profiles.minimal.state", placeholder: "secret" },
	});
});
