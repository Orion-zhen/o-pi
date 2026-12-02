import type { CoordinatedPresenceConfig } from "./coordinator-protocol.ts";
import { openDiscordRpc, type DiscordRpcConnection } from "./transport.ts";
import type { DiscordActivityPayload, PresenceConnectionStatus } from "./types.ts";

interface PresenceTarget {
	config: CoordinatedPresenceConfig;
	activity: DiscordActivityPayload;
}

/** 合并最新目标，串行打开、使用和关闭 RPC 连接。 */
export class DiscordCoordinatorOutput {
	private target: PresenceTarget | undefined;
	private connection: DiscordRpcConnection | undefined;
	private lastSent: string | undefined;
	private lastAttemptAt = -Infinity;
	private failed = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private working: Promise<void> | undefined;
	private clearPending = false;
	private status: PresenceConnectionStatus = "disconnected";

	constructor(private readonly onStatusChange: () => void) {}

	show(target: PresenceTarget): void {
		this.target = target;
		this.schedule();
	}

	async hide(): Promise<void> {
		if (!this.target) return this.working;
		this.target = undefined;
		this.clearPending = true;
		this.failed = false;
		clearTimeout(this.timer);
		await this.run();
	}

	getStatus(): PresenceConnectionStatus { return this.status; }

	private schedule(): void {
		clearTimeout(this.timer);
		const target = this.target;
		if (this.working || !target || targetKey(target) === this.lastSent) return;
		const interval = this.failed ? target.config.retryIntervalMs : target.config.updateIntervalMs;
		const delay = this.lastAttemptAt + interval - Date.now();
		if (delay <= 0) void this.run();
		else this.timer = setTimeout(() => { void this.run(); }, delay).unref();
	}

	private run(): Promise<void> {
		return this.working ??= Promise.resolve().then(() => this.sendLatest()).finally(async () => {
			// hide 后即使立刻 show，也必须先清理旧连接。
			while (this.clearPending) {
				this.clearPending = false;
				await this.closeConnection("clear");
			}
			this.working = undefined;
			this.schedule();
		});
	}

	private async sendLatest(): Promise<void> {
		let latest = this.target;
		if (this.clearPending || !latest) return;
		const { applicationId } = latest.config;
		if (this.connection && this.connection.applicationId !== applicationId) {
			await this.closeConnection("clear");
			if (this.clearPending || this.target !== latest) return;
		}
		this.lastAttemptAt = Date.now();
		try {
			if (!this.connection) {
				this.setStatus("connecting");
				const connection = await openDiscordRpc(applicationId, this.onDisconnect);
				latest = this.target;
				if (this.clearPending || latest?.config.applicationId !== applicationId) {
					await connection.close().catch(() => undefined);
					this.setStatus("disconnected");
					return;
				}
				this.connection = connection;
				this.setStatus("connected");
			}
			const connection = this.connection;
			await connection.setActivity(latest.activity);
			if (this.clearPending || this.connection !== connection) return;
			this.lastSent = targetKey(latest);
			this.failed = false;
		} catch {
			if (this.clearPending) return;
			this.failed = true;
			await this.closeConnection("discard");
		}
	}

	private async closeConnection(mode: "clear" | "discard"): Promise<void> {
		const connection = this.connection;
		this.connection = undefined;
		this.lastSent = undefined;
		this.setStatus("disconnected");
		if (!connection) return;
		if (mode === "clear") await connection.clearActivity().catch(() => undefined);
		await connection.close().catch(() => undefined);
	}

	private readonly onDisconnect = (connection: DiscordRpcConnection): void => {
		if (this.connection !== connection) return;
		this.connection = undefined;
		this.lastSent = undefined;
		this.failed = !this.clearPending;
		this.setStatus("disconnected");
		this.schedule();
	};

	private setStatus(status: PresenceConnectionStatus): void {
		if (this.status === status) return;
		this.status = status;
		this.onStatusChange();
	}
}

function targetKey(target: PresenceTarget): string {
	return JSON.stringify([target.config.applicationId, target.activity]);
}
