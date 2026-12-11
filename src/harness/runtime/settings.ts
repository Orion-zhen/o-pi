import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DEFAULT_MAX_AGENT_RETRY_DELAY_MS } from "@earendil-works/pi-ai/utils/retry";
import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { getAgentDir, normalizePath, resolvePath } from "../session/paths.ts";
import { DEFAULT_TOOL_NAMES, applyToolModifiers, isToolModifier } from "../tool-defaults/selection.ts";
import { toolEntries } from "../tool-defaults/settings.ts";
import { isRecord } from "../config/values.ts";
import { CACHE_WARMING_MODES, type CacheWarmingMode } from "./cache-warming-mode.ts";
import { readSettings, mergeSettings, type SessionConfigData } from "./settings-file.ts";
import type { ProjectTrust } from "./project-trust.ts";

type Scope = "global" | "project";
type QueueMode = "all" | "one-at-a-time";
export const DEFAULT_COMPACTION_SETTINGS = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };

function timeout(value: unknown, name: string) {
	if (value === undefined) return;
	if (typeof value === "string" && value.trim().toLowerCase() === "disabled") return 0;
	const n = typeof value === "string" && value.trim() ? Number(value) : value;
	if (typeof n !== "number" || !Number.isFinite(n) || n < 0) throw new Error(`Invalid ${name} setting: ${String(value)}`);
	return Math.floor(n);
}

export class WorkspaceSettings {
	private readonly paths: Record<Scope, string>;
	private global: SessionConfigData = {};
	private project: SessionConfigData = {};
	private settings: SessionConfigData;
	private errors: { scope: Scope; path: string; error: Error }[] = [];
	private invalidGlobal = false;
	private writing = Promise.resolve();

	constructor(cwd: string, private trusted: boolean) {
		this.paths = { global: join(resolvePath(getAgentDir()), "settings.json"), project: join(resolvePath(cwd), ".pi", "settings.json") };
		this.load("global");
		if (trusted) this.load("project");
		this.settings = mergeSettings(this.global, this.project);
	}

	private record(scope: Scope, error: unknown) { this.errors.push({ scope, path: this.paths[scope], error: error instanceof Error ? error : new Error(String(error)) }); }
	private load(scope: Scope) {
		try { this[scope] = readSettings(this.paths[scope]); if (scope === "global") this.invalidGlobal = false; }
		catch (error) { if (scope === "global") this.invalidGlobal = true; this.record(scope, error); }
	}

	static async open(cwd: string, trust: ProjectTrust, signal: AbortSignal) {
		const known = await trust.known(cwd);
		signal.throwIfAborted();
		const settings = new WorkspaceSettings(cwd, known ?? false);
		if (known === undefined) settings.setProjectTrusted(await trust.decide(cwd, settings.getDefaultProjectTrust()));
		signal.throwIfAborted();
		return settings;
	}

	getGlobalSettings() { return structuredClone(this.global); }
	getProjectSettings() { return structuredClone(this.project); }
	getSettings() { return structuredClone(this.settings); }
	getDefaultProjectTrust() { const mode = this.global.defaultProjectTrust; return mode === "always" || mode === "never" ? mode : "ask"; }
	isProjectTrusted() { return this.trusted; }
	setProjectTrusted(trusted: boolean) {
		if (this.trusted === trusted) return;
		this.trusted = trusted;
		if (trusted) this.load("project"); else this.project = {};
		this.settings = mergeSettings(this.global, this.project);
	}
	async reload() {
		await this.writing;
		this.load("global");
		if (this.trusted) this.load("project");
		this.settings = mergeSettings(this.global, this.project);
	}
	private update(change: (global: SessionConfigData) => void) {
		change(this.global);
		this.settings = mergeSettings(this.global, this.project);
		if (!this.invalidGlobal) this.writing = this.writing.then(() => { readSettings(this.paths.global, change); }).catch(error => this.record("global", error));
	}
	flush() { return this.writing; }
	drainErrors() { return this.errors.splice(0); }

	getDefaultTools() {
		const tools = toolEntries(this.settings.defaultTools);
		if (!tools) return;
		const names = tools.filter(t => !isToolModifier(t));
		return applyToolModifiers(names.length || !tools.length ? names : DEFAULT_TOOL_NAMES, tools);
	}
	getDefaultThinkingLevel() { return this.settings.defaultThinkingLevel; }
	getModelThinkingLevel(provider: string, id: string) { return this.settings.modelThinkingLevels?.[`${provider}/${id}`]; }
	getEnabledModels() { return this.settings.enabledModels; }
	setEnabledModels(patterns: string[]) { this.update(g => { g.enabledModels = [...patterns]; }); }
	setDefaultModelAndProvider(provider: string, model: string) { this.update(g => { g.defaultProvider = provider; g.defaultModel = model; }); }
	setDefaultThinkingLevel(level: ModelThinkingLevel) { this.update(g => { g.defaultThinkingLevel = level; }); }
	getOrCreateDeviceId() {
		const id = this.global.deviceId || randomUUID();
		if (!this.global.deviceId) this.update(g => { g.deviceId = id; });
		return id;
	}
	getCacheWarmingMode() { const mode = this.global.cacheWarming; return mode && CACHE_WARMING_MODES.includes(mode) ? mode : "idle"; }
	setCacheWarmingMode(mode: CacheWarmingMode) { this.update(g => { g.cacheWarming = mode; }); }
	getSteeringMode() { return this.settings.steeringMode || "one-at-a-time"; }
	getFollowUpMode() { return this.settings.followUpMode || "one-at-a-time"; }
	setSteeringMode(mode: QueueMode) { this.update(g => { g.steeringMode = mode; }); }
	setFollowUpMode(mode: QueueMode) { this.update(g => { g.followUpMode = mode; }); }
	getTransport() { return this.settings.transport ?? "auto"; }
	getThinkingBudgets() { return this.settings.thinkingBudgets; }
	getImageAutoResize() { return this.settings.images?.autoResize ?? true; }
	getBlockImages() { return this.settings.images?.blockImages ?? false; }
	setImageAutoResize(value: boolean) { this.update(g => { (g.images ??= {}).autoResize = value; }); }
	setBlockImages(value: boolean) { this.update(g => { (g.images ??= {}).blockImages = value; }); }
	getShellPath() { const path = this.settings.shellPath; return path ? normalizePath(path) : path; }
	getShellCommandPrefix() { return this.settings.shellCommandPrefix; }
	getCompactionEnabled() { return this.settings.compaction?.enabled ?? true; }
	setCompactionEnabled(value: boolean) { this.update(g => { (g.compaction ??= {}).enabled = value; }); }
	getCompactionSettings(model?: Pick<Model<string>, "id" | "provider">) {
		const c = this.settings.compaction;
		const id = model && `${model.provider}/${model.id}`;
		const entry = id ? c?.modelOverrides?.[id] : undefined;
		if (entry !== undefined && !isRecord(entry)) throw new Error(`Invalid compaction.modelOverrides["${id}"] setting: ${String(entry)}. Expected an object.`);
		const tokens = (field: "reserveTokens" | "keepRecentTokens") => {
			for (const [key, value] of [[`compaction.${field}`, c?.[field]], [`compaction.modelOverrides["${id}"].${field}`, entry?.[field]]] as const) {
				if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new Error(`Invalid ${key} setting: ${String(value)}. Expected a non-negative safe integer.`);
			}
			return entry?.[field] ?? c?.[field] ?? DEFAULT_COMPACTION_SETTINGS[field];
		};
		return { enabled: this.getCompactionEnabled(), reserveTokens: tokens("reserveTokens"), keepRecentTokens: tokens("keepRecentTokens") };
	}
	getBranchSummarySettings() { return { reserveTokens: 16384, skipPrompt: false, ...this.settings.branchSummary }; }
	getRetryEnabled() { return this.settings.retry?.enabled ?? true; }
	setRetryEnabled(value: boolean) { this.update(g => { (g.retry ??= {}).enabled = value; }); }
	getRetrySettings() { const retry = this.settings.retry; return { enabled: this.getRetryEnabled(), maxRetries: retry?.maxRetries ?? 3, baseDelayMs: retry?.baseDelayMs ?? 2000, maxAgentDelayMs: retry?.maxAgentDelayMs ?? DEFAULT_MAX_AGENT_RETRY_DELAY_MS }; }
	getProviderRetrySettings() { const provider = this.settings.retry?.provider; return { timeoutMs: provider?.timeoutMs, maxRetries: provider?.maxRetries, maxRetryDelayMs: provider?.maxRetryDelayMs ?? 60000 }; }
	getHttpIdleTimeoutMs() { return timeout(this.settings.httpIdleTimeoutMs, "httpIdleTimeoutMs") ?? 300000; }
	getWebSocketConnectTimeoutMs() { return timeout(this.settings.websocketConnectTimeoutMs, "websocketConnectTimeoutMs"); }
	getLastChangelogVersion() { return this.settings.lastChangelogVersion; }
	setLastChangelogVersion(version: string) { this.update(g => { g.lastChangelogVersion = version; }); }
	getTheme() { const t = this.settings.theme; return typeof t === "string" && !t.includes("/") ? t : undefined; }
}
