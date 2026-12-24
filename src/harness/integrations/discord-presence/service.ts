import { performance } from "node:perf_hooks";
import type { ConfigProject } from "../../config/loader.ts";
import { milliseconds } from "../../platform/time.ts";
import type { WorkspaceSite } from "../../workspace/site.ts";
import { PresenceActivityTracker, type ToolStreamEvent } from "./activity/tracker.ts";
import { findPresenceProfile, loadDiscordPresenceConfig } from "./config.ts";
import { DiscordPresenceCoordinatorClient } from "./coordinator/client.ts";
import { renderDiscordActivity } from "./activity/render.ts";
import type {
	DiscordActivityPayload,
	DiscordPresenceConfig,
	PresenceConnectionStatus,
	SelectedPresenceProfile,
} from "./types.ts";

const PROCESS_STARTED_AT = Math.floor(performance.timeOrigin);

interface PresenceSource {
	readonly cwd: string;
	readonly model: { id: string; name: string } | undefined;
	readonly sessionName: string | undefined;
}

interface PresenceStatusSnapshot {
	enabled: boolean;
	profile: string | undefined;
	connection: PresenceConnectionStatus;
}

type PresenceState =
	| { kind: "unloaded" }
	| { kind: "inactive" | "active"; config: DiscordPresenceConfig };

/** 管理 Presence 状态；所有 session 沿用当前 Pi 进程的计时起点。 */
export class DiscordPresenceService {
	private state: PresenceState = { kind: "unloaded" };
	private readonly activity = new PresenceActivityTracker();
	private readonly coordinator = new DiscordPresenceCoordinatorClient();
	private runtimeEnabled: boolean | undefined;
	private runtimeProfile: SelectedPresenceProfile | undefined;
	private generation = 0;
	private readonly project: string;
	private readonly configProject: ConfigProject;

	constructor(private readonly session: PresenceSource, site: WorkspaceSite) {
		const cwd = site.cwd(session);
		this.project = site.paths.basename(cwd) || cwd;
		this.configProject = site.configProject(session);
	}

	reload(): Promise<void> {
		return this.activate(this.runtimeEnabled);
	}

	enable(): Promise<void> {
		return this.activate(true);
	}

	async disable(): Promise<void> {
		this.runtimeEnabled = false;
		this.generation += 1;
		if (this.state.kind === "active") await this.deactivate(this.state.config);
	}

	async shutdown(): Promise<void> {
		this.generation += 1;
		this.activity.clear();
		await this.deactivate();
	}

	selectProfile(name: string): void {
		if (this.state.kind === "unloaded") throw new Error("Discord presence configuration is not loaded.");
		const profile = findPresenceProfile(this.state.config.profiles, name);
		if (!profile) throw new Error(`Unknown Discord presence profile: ${name}`);
		this.runtimeProfile = profile;
		this.publish();
	}

	profileNames(): string[] {
		return this.state.kind === "unloaded" ? [] : Object.keys(this.state.config.profiles);
	}

	status(): PresenceStatusSnapshot {
		const active = this.state.kind === "active";
		return {
			enabled: active,
			profile: this.state.kind === "unloaded" ? undefined : (this.runtimeProfile ?? this.state.config.profile).name,
			connection: active ? this.coordinator.getStatus() : "disabled",
		};
	}

	onTurnStart(): void {
		this.activity.startTurn();
		this.publish();
	}

	onToolStart(toolCallId: string, toolName: string, args: unknown): void {
		this.activity.startTool(toolCallId, toolName, args);
		this.publish();
	}

	onToolStream(event: ToolStreamEvent): void {
		if (this.activity.stream(event)) this.publish();
	}

	onMessageAbort(messageKey: string): void {
		this.activity.abortMessage(messageKey);
		this.publish();
	}

	onToolEnd(toolCallId: string): void {
		this.activity.endTool(toolCallId);
		this.publish();
	}

	onAgentSettled(): void {
		this.activity.clear();
		this.publish();
	}

	publish(): void {
		if (this.state.kind !== "active") return;
		const rendered = this.renderActivity(this.state.config);
		if (rendered !== undefined) this.coordinator.request(rendered);
	}

	private async activate(runtimeEnabled: boolean | undefined): Promise<void> {
		const generation = ++this.generation;
		const config = await loadDiscordPresenceConfig(this.configProject);
		if (generation !== this.generation) return;
		const enabled = runtimeEnabled ?? config.enabled;
		if (enabled && !config.application_id) throw new Error("application_id is required to enable Discord presence.");
		this.runtimeEnabled = runtimeEnabled;
		if (this.runtimeProfile) this.runtimeProfile = findPresenceProfile(config.profiles, this.runtimeProfile.name);
		if (!enabled) return this.deactivate(config);
		const initialActivity = this.renderActivity(config);
		this.state = { kind: "active", config };
		try {
			await this.coordinator.activate({
				applicationId: config.application_id,
				updateIntervalMs: milliseconds(config.update_interval_seconds),
				retryIntervalMs: milliseconds(config.retry_interval_seconds),
			}, PROCESS_STARTED_AT, initialActivity);
		} catch (error) {
			if (generation === this.generation) this.state = { kind: "inactive", config };
			throw error;
		}
	}

	private renderActivity(config: DiscordPresenceConfig): DiscordActivityPayload | undefined {
		const { model, sessionName } = this.session;
		const profile = this.runtimeProfile ?? config.profile;
		return renderDiscordActivity(config, profile.config, this.activity.current(), {
			project: this.project,
			model: model ? modelDisplayName(model) : "No model",
			session: sessionName ?? this.project,
			startedAt: PROCESS_STARTED_AT,
		});
	}

	private async deactivate(config?: DiscordPresenceConfig): Promise<void> {
		const wasActive = this.state.kind === "active";
		this.state = config ? { kind: "inactive", config } : { kind: "unloaded" };
		if (wasActive) await this.coordinator.deactivate();
	}
}

function modelDisplayName(model: { id: string; name: string }): string {
	const value = model.name || model.id;
	return value.split("/").at(-1) || value;
}
