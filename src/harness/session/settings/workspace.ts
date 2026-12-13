import { join } from "node:path";
import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { milliseconds } from "../../platform/time.ts";
import type { ToolPreferences } from "../../tools/defaults/types.ts";
import { CONFIG_DEFINITIONS as definitions } from "../../workspace/config/loader.ts";
import { Preferences } from "../../workspace/config/preferences.ts";
import type { ProjectTrust } from "../../workspace/trust/project.ts";
import type { ModelPreferences } from "../../models/config/preferences.ts";
import type { Notices, ResourcePreferences, SessionPreferences } from "./types.ts";

export class WorkspaceSettings {
	readonly session = new Preferences<SessionPreferences>(definitions.session);
	readonly model = new Preferences<ModelPreferences>(definitions.model);
	readonly tools = new Preferences<ToolPreferences>(definitions.tools);
	readonly resources = new Preferences<ResourcePreferences>(definitions.resources);
	private readonly notifications = new Preferences<Notices>(definitions.notices);
	get notices() { return this.notifications.global; }

	constructor(private cwd: string, private trusted: boolean) { this.reload(); }

	static async open(cwd: string, trust: ProjectTrust, signal: AbortSignal) {
		const known = await trust.known(cwd);
		signal.throwIfAborted();
		const settings = new WorkspaceSettings(cwd, known ?? false);
		if (known === undefined && await trust.decide(cwd, settings.resources.global.default_project_trust)) settings.reload(true);
		signal.throwIfAborted();
		return settings;
	}

	isProjectTrusted() { return this.trusted; }
	reload(trusted = this.trusted) {
		const root = trusted ? join(this.cwd, ".pi", "configs") : undefined;
		// 先校验所有模块，任一文件出错时保留完整的上次配置。
		const apply = [this.session, this.model, this.tools, this.resources, this.notifications].map(module => module.prepare(root));
		for (const commit of apply) commit();
		this.trusted = trusted;
	}

	setEnabledModels(patterns: string[]) { this.model.save([[["enabled_models"], patterns]]); }
	setDefaultModel(provider: string, model: string, level: ModelThinkingLevel) {
		this.model.save([[["default_provider"], provider], [["default_model"], model], [["default_thinking_level"], level]]);
	}
	getCompactionSettings(model?: Pick<Model<string>, "id" | "provider">) {
		const { enabled, reserve_tokens, keep_recent_tokens, model_overrides } = this.session.value.compaction;
		const override = model && model_overrides[`${model.provider}/${model.id}`];
		return { enabled, reserveTokens: override?.reserve_tokens ?? reserve_tokens, keepRecentTokens: override?.keep_recent_tokens ?? keep_recent_tokens };
	}
	getRetrySettings() {
		const { enabled, max_retries, base_delay_seconds, max_agent_delay_seconds } = this.model.value.retry;
		return {
			enabled, maxRetries: max_retries, baseDelayMs: milliseconds(base_delay_seconds),
			...(max_agent_delay_seconds !== undefined && { maxAgentDelayMs: milliseconds(max_agent_delay_seconds) }),
		};
	}
}
