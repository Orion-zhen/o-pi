import type { UsageContext } from "./auth.ts";
import { collectUsageSnapshot } from "./client.ts";
import { consumeCodexResetCredit } from "./providers/codex.ts";
import { UsageRequestError, type UsageResetRequest, type UsageResetOutcome, type UsageSnapshot } from "./types.ts";

const CACHE_TTL_MS = 60_000;

/** 为 /usage 提供短期内存缓存和并发请求合并。缓存中不含凭据。 */
export class UsageService {
	private cached: { loadedAt: number; snapshot: UsageSnapshot } | undefined;
	private inFlight: Promise<UsageSnapshot> | undefined;
	private consuming = false;

	async consumeCodexCredit(context: UsageContext, request: UsageResetRequest): Promise<UsageResetOutcome> {
		if (this.consuming) throw new UsageRequestError("busy");
		this.consuming = true;
		this.invalidate();
		try {
			return await consumeCodexResetCredit(context, request);
		} finally {
			// 超时或取消也可能已在服务端消费，不能继续使用旧缓存。
			this.invalidate();
			this.consuming = false;
		}
	}

	private invalidate(): void {
		this.cached = undefined;
		this.inFlight = undefined;
	}

	async load(context: UsageContext, refresh: boolean): Promise<UsageSnapshot> {
		if (!refresh && this.cached !== undefined) {
			const age = Date.now() - this.cached.loadedAt;
			if (age >= 0 && age < CACHE_TTL_MS) return this.cached.snapshot;
		}
		if (this.inFlight !== undefined) return this.inFlight;

		const request = collectUsageSnapshot(context);
		this.inFlight = request;
		try {
			const snapshot = await request;
			if (this.inFlight === request && !this.consuming && snapshot.providers.every((provider) => provider.kind !== "error")) {
				this.cached = { loadedAt: Date.now(), snapshot };
			}
			return snapshot;
		} finally {
			if (this.inFlight === request) this.inFlight = undefined;
		}
	}
}
