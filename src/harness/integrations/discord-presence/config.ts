import {
	CONFIG_DEFINITIONS,
	ConfigError,
	type ConfigProject,
	loadValidatedConfigLayers,
} from "../../workspace/config/loader.ts";
import { mergeConfigValues } from "../../workspace/config/values.ts";
import { PRESENCE_TEMPLATE_KEYS, PRESENCE_TEMPLATE_PATTERN, type DiscordPresenceConfig, type PresenceProfileConfig, type SelectedPresenceProfile } from "./types.ts";

const TEMPLATE_KEYS = new Set<string>(PRESENCE_TEMPLATE_KEYS);

// 分层 Schema 允许档位稀疏覆盖，合并后再检查每个档位是否完整。
type LoadedConfig = Omit<DiscordPresenceConfig, "profiles" | "profile"> & {
	profile: string;
	$schema?: string;
	profiles: Record<string, Partial<PresenceProfileConfig>>;
};

export async function loadDiscordPresenceConfig(projectCwd: ConfigProject | undefined): Promise<DiscordPresenceConfig> {
	const [defaults, ...overrides] = await loadValidatedConfigLayers(CONFIG_DEFINITIONS.discordPresence, projectCwd);
	const raw = defaults.value as LoadedConfig;
	for (const layer of overrides) {
		const { profiles, assets, ...fields } = layer.value as Partial<LoadedConfig>;
		Object.assign(raw, fields);
		if (assets) raw.assets = mergeConfigValues(raw.assets, assets) as LoadedConfig["assets"];
		// 档位按字段覆盖，details 整体替换。
		for (const [name, profile] of Object.entries(profiles ?? {})) raw.profiles[name] = { ...raw.profiles[name], ...profile };
	}
	const { $schema: _schema, profiles, profile: name, ...rest } = raw;
	validateProfiles(profiles);
	if (rest.enabled && rest.application_id.length === 0) {
		throw new ConfigError("application_id is required when Discord presence is enabled.");
	}
	const profile = findPresenceProfile(profiles, name);
	if (!profile) throw new ConfigError("Selected Discord presence profile does not exist.", { profile: name });
	const config = { ...rest, profiles, profile };
	validateTemplates(config);
	return config;
}

export function findPresenceProfile(profiles: DiscordPresenceConfig["profiles"], name: string): SelectedPresenceProfile | undefined {
	const config = Object.hasOwn(profiles, name) ? profiles[name] : undefined;
	return config && { name, config };
}

function validateProfiles(
	profiles: Record<string, Partial<PresenceProfileConfig>>,
): asserts profiles is Record<string, PresenceProfileConfig> {
	for (const [name, profile] of Object.entries(profiles)) {
		if (profile.details === undefined || profile.state === undefined || profile.show_elapsed === undefined) {
			throw new ConfigError("Discord presence profile is incomplete.", { profile: name });
		}
	}
}

function validateTemplates(config: DiscordPresenceConfig): void {
	const templates: Array<{ path: string; value: string }> = [
		{ path: "assets.large.text", value: config.assets.large.text },
		{ path: "assets.small.text", value: config.assets.small.text },
	];
	for (const [name, profile] of Object.entries(config.profiles)) {
		templates.push({ path: `profiles.${name}.state`, value: profile.state });
		for (const [kind, value] of Object.entries(profile.details)) {
			templates.push({ path: `profiles.${name}.details.${kind}`, value });
		}
	}
	for (const template of templates) {
		for (const match of template.value.matchAll(PRESENCE_TEMPLATE_PATTERN)) {
			const placeholder = match[0].slice(1, -1);
			if (!TEMPLATE_KEYS.has(placeholder)) {
				throw new ConfigError("Discord presence template contains an unknown placeholder.", {
					path: template.path, placeholder,
				});
			}
		}
	}
}
