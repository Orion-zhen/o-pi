import type { UsageContext } from "./auth.ts";
import { collectUsageSnapshot } from "./client.ts";
import { consumeCodexResetCredit } from "./providers/codex.ts";
import { UsageRequestError, type UsageResetRequest, type UsageResetOutcome, type UsageSnapshot } from "./types.ts";

const CACHE_TTL_MS = 60_000;

/** 短期缓存用量查询结果，合并并发请求。缓存中不含凭据。 */
export class UsageService {
	private cached: { loadedAt: number; snapshot: UsageSnapshot } | undefined;
	private inFlight: Promise<UsageSnapshot> | undefined;
	private consuming: Promise<UsageResetOutcome> | undefined;

	async consumeCodexCredit(context: UsageContext, request: UsageResetRequest): Promise<UsageResetOutcome> {
		if (this.consuming) throw new UsageRequestError("busy");
		// 超时或取消也可能已在服务端消费，不能继续使用旧缓存。
		this.cached = undefined;
		this.inFlight = undefined;
		this.consuming = consumeCodexResetCredit(context, request);
		try { return await this.consuming; }
		finally { this.consuming = undefined; }
	}

	async load(context: UsageContext, refresh: boolean): Promise<UsageSnapshot> {
		// 兑换期间重开面板，等请求结束后再查余额，结果不明时也不重试兑换。
		if (this.consuming) await Promise.allSettled([this.consuming]);
		if (!refresh && this.cached !== undefined) {
			const age = Date.now() - this.cached.loadedAt;
			if (age >= 0 && age < CACHE_TTL_MS) return this.cached.snapshot;
		}
		if (this.inFlight !== undefined) return this.inFlight;

		const request = collectUsageSnapshot(context);
		this.inFlight = request;
		try {
			const snapshot = await request;
			if (this.inFlight === request && snapshot.providers.every((provider) => provider.kind !== "error")) {
				this.cached = { loadedAt: Date.now(), snapshot };
			}
			return snapshot;
		} finally {
			if (this.inFlight === request) this.inFlight = undefined;
		}
	}
}
