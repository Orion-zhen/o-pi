import type { CoordinatedPresenceConfig } from "../../../../src/harness/integrations/discord-presence/coordinator/protocol.ts";
import type { DiscordRpcConnection } from "../../../../src/harness/integrations/discord-presence/coordinator/transport.ts";
import type { DiscordActivityPayload } from "../../../../src/harness/integrations/discord-presence/types.ts";

export function coordinatedConfig(applicationId = "123456789012345678"): CoordinatedPresenceConfig {
	return { applicationId, updateIntervalMs: 5_000, retryIntervalMs: 30_000 };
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
