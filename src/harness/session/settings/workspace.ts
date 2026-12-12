import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Model, ModelThinkingLevel, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { milliseconds } from "../../platform/time.ts";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { defaultShell, expandShell, savedToolEntries } from "../../tools/defaults/settings.ts";
import { isToolModifier, resolveToolDefaults } from "../../tools/defaults/selection.ts";
import { CONFIG_DEFINITIONS as definitions, parseConfigOverlay, readDefaultJsoncConfigSync, userAgentConfigPath, type ConfigDefinition } from "../../workspace/config/loader.ts";
import { withConfigFileLock, writeConfigFileSync } from "../../workspace/config/file.ts";
import { mergeConfigValues } from "../../workspace/config/values.ts";
import type { ProjectTrust } from "../../workspace/trust/project.ts";
import { editUserConfig, readText, type ConfigEdit } from "./file.ts";
import type { ModelPreferences, Notices, ResourcePreferences, SessionPreferences, ToolPreferences } from "./types.ts";

class Preferences<T extends object> {
	readonly defaults: T;
	user: Partial<T> = {};
	global: T;
	project: Partial<T> = {};
	value: T;

	constructor(private definition: ConfigDefinition) {
		this.defaults = readDefaultJsoncConfigSync<T>(definition);
		this.value = this.global = this.defaults;
	}

	prepare(root?: string) {
		const read = (scope: "user" | "project", file: string) => {
			const text = readText(file);
			return text === undefined ? {} : parseConfigOverlay(this.definition, scope, file, text);
		};
		const user = read("user", userAgentConfigPath(this.definition));
		const project = root && this.definition.project ? read("project", join(root, this.definition.fileName)) : {};
		return () => {
			this.project = project as Partial<T>;
			this.merge(user);
		};
	}

	save(changes: ConfigEdit[]) {
		if (changes.length) this.merge(editUserConfig(this.definition, this.defaults, () => changes));
	}

	private merge(user: object) {
		this.user = user as Partial<T>;
		this.global = mergeConfigValues(this.defaults, user) as T;
		this.value = mergeConfigValues(this.global, this.project) as T;
	}
}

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
		if (known === undefined) settings.setProjectTrusted(await trust.decide(cwd, settings.getDefaultProjectTrust()));
		signal.throwIfAborted();
		return settings;
	}

	getDefaultProjectTrust() { return this.resources.global.default_project_trust; }
	isProjectTrusted() { return this.trusted; }
	setProjectTrusted(trusted: boolean) {
		if (this.trusted === trusted) return;
		this.reload(trusted);
	}
	reload(trusted = this.trusted) {
		const root = trusted ? join(this.cwd, ".pi", "configs") : undefined;
		// 先校验所有模块，任一文件出错时保留完整的上次配置。
		const apply = [this.session, this.model, this.tools, this.resources, this.notifications].map(module => module.prepare(root));
		for (const commit of apply) commit();
		this.trusted = trusted;
	}

	get userToolEntries() {
		const entries = this.tools.user.default_tools;
		return entries && expandShell(entries, defaultShell(this.tools.global.shell, process.platform));
	}
	get toolEntries() {
		const user = this.userToolEntries;
		const entries = this.tools.project.default_tools;
		if (!entries?.length) return user;
		const project = expandShell(entries, defaultShell(this.tools.global.shell, process.platform));
		if (user && project.every(isToolModifier)) {
			if (!user.length) return savedToolEntries(resolveToolDefaults(user, project), project);
			return [...user, ...project];
		}
		return project;
	}
	toolPreset(platform: NodeJS.Platform, remote: boolean) {
		const shell = defaultShell(remote ? this.tools.defaults.shell : this.tools.global.shell, platform);
		const { default_tools } = this.tools.defaults;
		return { shell, defaultTools: default_tools, base: expandShell(default_tools, shell) };
	}
	getDefaultTools() { return resolveToolDefaults(this.toolPreset(process.platform, false).base, this.toolEntries); }
	getDefaultThinkingLevel() { return this.model.value.default_thinking_level; }
	getEnableSkillCommands() { return this.resources.value.enable_skill_commands; }
	getEnabledModels() { return this.model.value.enabled_models; }
	setEnabledModels(patterns: string[]) { this.model.save([[["enabled_models"], patterns]]); }
	setDefaultModel(provider: string, model: string, level: ModelThinkingLevel) {
		this.model.save([[["default_provider"], provider], [["default_model"], model], [["default_thinking_level"], level]]);
	}
	getOrCreateDeviceId() {
		const file = join(getAgentDir(), "state", "device-id");
		return withConfigFileLock(file, 0o700, () => {
			const existing = readText(file);
			if (existing) return existing.trim();
			const id = randomUUID();
			writeConfigFileSync(file, id);
			return id;
		});
	}
	getCacheWarmingMode() { return this.session.global.cache_warming; }
	getSteeringMode() { return this.session.value.steering_mode; }
	getFollowUpMode() { return this.session.value.follow_up_mode; }
	getImageAutoResize() { return this.session.value.images.auto_resize; }
	getBlockImages() { return this.session.value.images.block_images; }
	getCompactionSettings(model?: Pick<Model<string>, "id" | "provider">) {
		const { enabled, reserve_tokens, keep_recent_tokens, model_overrides } = this.session.value.compaction;
		const override = model && model_overrides[`${model.provider}/${model.id}`];
		return { enabled, reserveTokens: override?.reserve_tokens ?? reserve_tokens, keepRecentTokens: override?.keep_recent_tokens ?? keep_recent_tokens };
	}
	getBranchSummaryReserveTokens() { return this.session.value.branch_summary.reserve_tokens; }
	getRetrySettings() {
		const { enabled, max_retries, base_delay_seconds, max_agent_delay_seconds } = this.model.value.retry;
		return {
			enabled, maxRetries: max_retries, baseDelayMs: milliseconds(base_delay_seconds),
			...(max_agent_delay_seconds !== undefined && { maxAgentDelayMs: milliseconds(max_agent_delay_seconds) }),
		};
	}
	getModelRequestSettings(options: SimpleStreamOptions = {}): SimpleStreamOptions {
		const { retry: { provider }, transport, thinking_budgets, http_idle_timeout_seconds, websocket_connect_timeout_seconds } = this.model.value;
		const timeoutMs = provider?.timeout_seconds !== undefined ? milliseconds(provider.timeout_seconds)
			: http_idle_timeout_seconds === 0 ? 2147483647 : milliseconds(http_idle_timeout_seconds);
		return {
			...options, timeoutMs: options.timeoutMs ?? timeoutMs,
			...(websocket_connect_timeout_seconds !== undefined && { websocketConnectTimeoutMs: options.websocketConnectTimeoutMs ?? milliseconds(websocket_connect_timeout_seconds) }),
			...(provider?.max_retries !== undefined && { maxRetries: options.maxRetries ?? provider.max_retries }),
			...(provider?.max_retry_delay_seconds !== undefined && { maxRetryDelayMs: options.maxRetryDelayMs ?? milliseconds(provider.max_retry_delay_seconds) }),
			...(thinking_budgets && { thinkingBudgets: thinking_budgets }), ...(transport && { transport }),
		};
	}
}
