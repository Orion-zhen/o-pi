import type { WorkspaceSession } from "../../session/workspace-session.ts";
import {
	CACHE_WARMING_MAX_AGE_MS, CACHE_WARMING_MAX_IDLE_AGE_MS, evaluateCacheWarming, getCacheWarmingDelayMs,
	getCacheWarmingRequestOptions, getPromptCacheTtlMs, isCacheWarmingReplayable, type Api, type AssistantMessage,
	type CacheWarmingDecision, type Context, type Model, type ModelsSimpleStreamOptions,
} from "@earendil-works/pi-ai";
import type { SessionStream } from "./stream.ts";
import type { SessionManager } from "../../session/history/manager.ts";
import type { UsageEntry } from "../../session/history/types.ts";
import type { CacheWarmingMode } from "./cache-warming-mode.ts";

export interface CacheWarmingStatus {
	state: "inactive" | "scheduled" | "refreshing";
	reason?: string;
	nextWarmAt?: number;
	decision?: CacheWarmingDecision;
}
interface Run {
	model: Model<Api>;
	context: Context;
	options: ModelsSimpleStreamOptions;
	current(): boolean;
	ttl: number;
	delay: number;
	deadline: number;
	start: number;
	controller: AbortController;
	phase: "streaming" | "idle";
	next: number;
	timer: ReturnType<typeof setTimeout> | undefined;
}

/** 每次正式会话请求替换上一条保温任务。摘要和保温请求自身不重置有效期。 */
export class CacheWarmer {
	private run: Run | undefined;
	private inactive: CacheWarmingStatus = { state: "inactive", reason: "waiting for first request" };
	onStatusChanged?: () => void;
	onWarmed?: (entry: UsageEntry) => void;
	constructor(private send: SessionStream, private manager: SessionManager, private mode: () => CacheWarmingMode) {}

	stream(session: WorkspaceSession, model: Model<Api>, context: Context, options: ModelsSimpleStreamOptions) {
		if (options.sessionId === this.manager.getSessionId()) {
			const prefix = session.messages.slice();
			this.start(model, context, options, () => session.model === model
				&& prefix.every((message, index) => session.messages[index] === message));
		}
		return this.send(model, context, options);
	}

	get status(): CacheWarmingStatus {
		if (this.mode() === "off") return { state: "inactive", reason: "cache warming disabled" };
		const run = this.run;
		if (!run) return this.inactive;
		if (!run.current()) return { state: "inactive", reason: "conversation context changed" };
		const decision = this.evaluate(run);
		if (!decision.economicsAvailable && run.timer) return { state: "inactive", reason: "cache economics unavailable" };
		return run.timer ? { state: "scheduled", nextWarmAt: run.next, decision } : { state: "refreshing", decision };
	}

	private start(model: Model<Api>, context: Context, options: ModelsSimpleStreamOptions, current: () => boolean) {
		this.cancel();
		if (this.mode() === "off") return this.stop("cache warming disabled");
		if (!isCacheWarmingReplayable(model, options)) return this.stop("request cannot be replayed safely");
		const ttl = getPromptCacheTtlMs(model, options);
		if (ttl === undefined) return this.stop(options.cacheRetention === "none" ? "request disabled prompt caching" : "cache lifetime unavailable");
		const delay = getCacheWarmingDelayMs(ttl);
		if (delay === undefined) return this.stop("cache lifetime unavailable");
		this.run = { model, context, options, current, ttl, delay, start: Date.now(), controller: new AbortController(),
			phase: "streaming", next: 0, deadline: 0, timer: undefined };
		this.schedule(this.run);
	}

	onCatalogChanged() {
		if (this.run && !this.run.current()) this.stop("conversation context changed");
	}

	onAgentSettled() {
		const run = this.run;
		if (!run) return;
		if (this.mode() === "streaming") return this.stop("agent run settled");
		run.phase = "idle";
		if (run.next > run.start + CACHE_WARMING_MAX_IDLE_AGE_MS || Date.now() >= run.start + CACHE_WARMING_MAX_IDLE_AGE_MS) this.stop("30-minute idle safety limit reached");
	}

	onModeChanged() {
		if (this.mode() === "off") this.stop("cache warming disabled");
		else if (!this.run && this.inactive.reason === "cache warming disabled") this.stop("waiting for first request");
		else if (this.mode() === "streaming" && this.run?.phase === "idle") this.stop("agent run settled");
	}

	cancel() {
		const run = this.run;
		this.run = undefined;
		if (run) { clearTimeout(run.timer); run.controller.abort(); }
	}

	private statusChanged() {
		try { this.onStatusChanged?.(); }
		catch (error) { console.error("Cache warming status notification failed:", error); }
	}

	private stop(reason: string, stopped?: Pick<CacheWarmingStatus, "decision">) {
		this.cancel();
		this.inactive = { state: "inactive", reason, ...stopped };
		this.statusChanged();
	}

	private schedule(run: Run) {
		run.next = Date.now() + run.delay;
		// 从休眠中唤醒时宁可跳过保温，也不在缓存过期后发送全价请求。
		run.deadline = run.next + Math.floor((run.ttl - run.delay) / 2);
		const idle = run.phase === "idle";
		const limit = run.start + (idle ? CACHE_WARMING_MAX_IDLE_AGE_MS : CACHE_WARMING_MAX_AGE_MS);
		if (run.next > limit || Date.now() >= limit) return this.stop(idle ? "30-minute idle safety limit reached" : "one-hour safety limit reached");
		run.timer = setTimeout(() => {
			void this.refresh(run).catch(error => {
				console.error("Cache warming failed:", error);
				if (this.run === run) this.stop("cache warming failed");
			});
		}, Math.max(0, run.next - Date.now()));
		run.timer.unref?.();
		this.statusChanged();
	}

	private current(run: Run) {
		if (run !== this.run) return false;
		this.onModeChanged();
		if (this.run && !run.current()) this.stop("conversation context changed");
		return this.run === run;
	}

	private inTime(run: Run) {
		if (Date.now() <= run.deadline) return true;
		this.stop("cache refresh deadline missed");
		return false;
	}

	private evaluate(run: Run) {
		const last = this.manager.getBranch().findLast(entry => entry.type === "message" && entry.message.role === "assistant");
		const usage = last?.type === "message" && last.message.role === "assistant" ? last.message.usage : undefined;
		return evaluateCacheWarming(run.model, usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0, run.phase);
	}

	private async refresh(run: Run) {
		run.timer = undefined;
		if (!this.current(run) || !this.inTime(run)) return;
		const decision = this.evaluate(run);
		if (decision.action === "stop") return this.stop(decision.economicsAvailable ? "expected savings below threshold" : "cache economics unavailable", { decision });
		this.statusChanged();
		const options = getCacheWarmingRequestOptions(run.options, run.controller.signal);
		let message: AssistantMessage | undefined;
		try {
			message = await this.send(run.model, run.context, options, reason => {
				if (this.run === run) this.stop(reason);
				throw new Error(reason);
			}).result();
		} catch { /* 请求失败时等待下一次保温。 */ }
		if (!this.current(run)) return;
		if (message && message.stopReason !== "error" && message.stopReason !== "aborted") {
			let entry: UsageEntry;
			try { entry = this.manager.appendUsage("cache_warm", message.provider, message.responseModel ?? message.model, message.usage); }
			catch (error) { return this.stop(`cache warming usage write failed: ${error instanceof Error ? error.message : String(error)}`); }
			this.onWarmed?.(entry);
		}
		if (this.run === run) this.schedule(run);
	}
}
