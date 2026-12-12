import { CONFIG_DEFINITIONS, readDefaultJsoncConfigSync } from "../../../../src/harness/workspace/config/loader.ts";
import type { CoordinatedPresenceConfig } from "../../../../src/harness/integrations/discord-presence/coordinator/protocol.ts";
import type { DiscordRpcConnection } from "../../../../src/harness/integrations/discord-presence/coordinator/transport.ts";
import type { DiscordActivityPayload, DiscordPresenceConfig, PresenceProfileConfig } from "../../../../src/harness/integrations/discord-presence/types.ts";

export function enabledConfig(): DiscordPresenceConfig {
	const config = readDefaultJsoncConfigSync<Omit<DiscordPresenceConfig, "profile">>(CONFIG_DEFINITIONS.discordPresence);
	const detailed = configuredProfile(config, "detailed");
	detailed.state = "{project} · {model}";
	return { ...config, profile: { name: "detailed", config: detailed } };
}

export function coordinatedConfig(applicationId = "123456789012345678"): CoordinatedPresenceConfig {
	return { applicationId, updateIntervalMs: 5_000, retryIntervalMs: 30_000 };
}

export function configuredProfile(config: Pick<DiscordPresenceConfig, "profiles">, name: string): PresenceProfileConfig {
	const profile = config.profiles[name];
	if (profile === undefined) throw new Error(`Missing test profile: ${name}`);
	return profile;
}

export class FakeTransport implements DiscordRpcConnection {
	readonly activities: DiscordActivityPayload[] = [];
	clearCount = 0;
	closeCount = 0;
	constructor(readonly applicationId: string, readonly onDisconnect: (connection: DiscordRpcConnection) => void) {}
	async setActivity(activity: DiscordActivityPayload): Promise<void> { this.activities.push(activity); }
	async clearActivity(): Promise<void> { this.clearCount += 1; }
	async close(): Promise<void> { this.closeCount += 1; }
}
