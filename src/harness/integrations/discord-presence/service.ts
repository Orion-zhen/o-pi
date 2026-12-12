import { milliseconds } from "../../platform/time.ts";
import { performance } from "node:perf_hooks";
import { PresenceActivityTracker, type ToolStreamEvent } from "./activity/tracker.ts";
import { findPresenceProfile, loadDiscordPresenceConfig } from "./config.ts";
import { DiscordPresenceCoordinatorClient } from "./coordinator/client.ts";
import { renderDiscordActivity } from "./activity/render.ts";
import type {
	DiscordActivityPayload,
	DiscordPresenceConfig,
	PresenceConnectionStatus,
	PresenceSession,
	SelectedPresenceProfile,
} from "./types.ts";

export interface PresenceStartContext {
	project: string;
	configProject: import("../../workspace/config/loader.ts").ConfigProject | undefined;
	model: { id: string; name: string } | undefined;
	sessionName: string | undefined;
	idle: boolean;
}

interface PresenceStatusSnapshot {
	enabled: boolean;
	profile: string | undefined;
	connection: PresenceConnectionStatus;
}

interface LoadedPresenceState {
	config: DiscordPresenceConfig;
	session: PresenceSession;
	profile: SelectedPresenceProfile;
}

type PresenceState =
	| { kind: "unloaded" }
	| { kind: "inactive" | "active"; loaded: LoadedPresenceState };

/** 管理 Presence 状态；所有 session 沿用当前 Pi 进程的计时起点。 */
export class DiscordPresenceService {
	private state: PresenceState = { kind: "unloaded" };
	private readonly activity = new PresenceActivityTracker();
	private readonly coordinator = new DiscordPresenceCoordinatorClient();
	private runtimeEnabled: boolean | undefined;
	private runtimeProfile: string | undefined;
	private generation = 0;
	private readonly processStartedAt = Math.floor(performance.timeOrigin);

	async startSession(context: PresenceStartContext): Promise<void> {
		this.runtimeEnabled = undefined;
		this.runtimeProfile = undefined;
		this.activity.clear();
		await this.activate(context);
	}

	async reload(context: PresenceStartContext): Promise<void> {
		await this.activate(context);
	}

	async enable(context: PresenceStartContext): Promise<void> {
		await this.activate(context, true);
	}

	async disable(): Promise<void> {
		this.runtimeEnabled = false;
		this.generation += 1;
		if (this.state.kind === "active") await this.deactivate(this.state.loaded);
	}

	async shutdown(): Promise<void> {
		this.generation += 1;
		this.activity.clear();
		await this.deactivate();
	}

	selectProfile(name: string): void {
		if (this.state.kind === "unloaded") throw new Error("Discord presence configuration is not loaded.");
		const loaded = this.state.loaded;
		const profile = findPresenceProfile(loaded.config.profiles, name);
		if (!profile) throw new Error(`Unknown Discord presence profile: ${name}`);
		loaded.profile = profile;
		this.runtimeProfile = name;
		this.publish();
	}

	profileNames(): string[] {
		return this.state.kind === "unloaded" ? [] : Object.keys(this.state.loaded.config.profiles);
	}

	status(): PresenceStatusSnapshot {
		const active = this.state.kind === "active";
		return {
			enabled: active,
			profile: this.state.kind === "unloaded" ? undefined : this.state.loaded.profile.name,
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

	onModelSelect(model: { id: string; name: string }): void {
		if (this.state.kind !== "unloaded") this.state.loaded.session.model = modelDisplayName(model);
		this.publish();
	}

	onSessionName(name: string | undefined): void {
		if (this.state.kind !== "unloaded") {
			this.state.loaded.session.session = name ?? this.state.loaded.session.project;
		}
		this.publish();
	}

	private async activate(context: PresenceStartContext, runtimeEnabled = this.runtimeEnabled): Promise<void> {
		const generation = ++this.generation;
		const config = await loadDiscordPresenceConfig(context.configProject);
		if (generation !== this.generation) return;
		const enabled = runtimeEnabled ?? config.enabled;
		if (enabled && !config.application_id) throw new Error("application_id is required to enable Discord presence.");
		const runtimeProfile = this.runtimeProfile === undefined ? undefined : findPresenceProfile(config.profiles, this.runtimeProfile);
		const { project } = context;
		const session: PresenceSession = {
			project,
			model: context.model === undefined ? "No model" : modelDisplayName(context.model),
			session: context.sessionName ?? project,
			startedAt: this.processStartedAt,
		};
		const loaded = { config, session, profile: runtimeProfile ?? config.profile };
		if (!context.idle) this.activity.startTurn();
		this.runtimeEnabled = runtimeEnabled;
		this.runtimeProfile = runtimeProfile?.name;
		if (!enabled) {
			await this.deactivate(loaded);
			return;
		}
		const initialActivity = this.renderActivity(loaded);
		this.state = { kind: "active", loaded };
		try {
			await this.coordinator.activate({
				applicationId: config.application_id,
				updateIntervalMs: milliseconds(config.update_interval_seconds),
				retryIntervalMs: milliseconds(config.retry_interval_seconds),
			}, session.startedAt, initialActivity);
		} catch (error) {
			if (generation === this.generation) this.state = { kind: "inactive", loaded };
			throw error;
		}
	}

	private renderActivity(state: LoadedPresenceState): DiscordActivityPayload | undefined {
		return renderDiscordActivity(
			state.config,
			state.profile.config,
			this.activity.current(),
			state.session,
		);
	}

	private async deactivate(loaded?: LoadedPresenceState): Promise<void> {
		const wasActive = this.state.kind === "active";
		this.state = loaded ? { kind: "inactive", loaded } : { kind: "unloaded" };
		if (wasActive) await this.coordinator.deactivate();
	}

	private publish(): void {
		if (this.state.kind !== "active") return;
		const rendered = this.renderActivity(this.state.loaded);
		if (rendered !== undefined) this.coordinator.request(rendered);
	}
}

function modelDisplayName(model: { id: string; name: string }): string {
	const value = model.name || model.id;
	return value.split("/").at(-1) || value;
}
