import type { DiscordActivityPayload } from "../types.ts";

const RPC_TIMEOUT_MS = 2_000;

export interface DiscordRpcConnection {
	applicationId: string;
	setActivity(activity: DiscordActivityPayload): Promise<void>;
	clearActivity(): Promise<void>;
	close(): Promise<void>;
}

export async function openDiscordRpc(applicationId: string, onDisconnect: (connection: DiscordRpcConnection) => void): Promise<DiscordRpcConnection> {
	const { Client } = await import("@xhayper/discord-rpc");
	const client = new Client({ clientId: applicationId, transport: { type: "ipc" } });
	try {
		await client.login();
		const user = client.user;
		if (!user) throw new Error("Discord RPC connected without a local user.");
		const connection: DiscordRpcConnection = {
			applicationId,
			async setActivity(activity) { await withTimeout(user.setActivity(activity)); },
			clearActivity: () => withTimeout(user.clearActivity()),
			close() {
				client.off("disconnected", disconnected);
				return withTimeout(client.destroy());
			},
		};
		function disconnected() { onDisconnect(connection); }
		client.once("disconnected", disconnected);
		return connection;
	} catch (error) {
		await withTimeout(client.destroy()).catch(() => undefined);
		throw error;
	}
}

async function withTimeout<T>(promise: Promise<T>): Promise<T> {
	const { promise: timeout, reject } = Promise.withResolvers<never>();
	const timer = setTimeout(() => reject(new Error("Discord RPC operation timed out.")), RPC_TIMEOUT_MS).unref();
	try {
		return await Promise.race([promise, timeout]);
	} finally {
		clearTimeout(timer);
	}
}
