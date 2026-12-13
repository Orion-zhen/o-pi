import { UsageRequestError, type UsageResetOutcome, type UsageResetRequest, type UsageSnapshot } from "../../harness/models/usage/types.ts";
import { UsageHttpError } from "../../harness/models/usage/request.ts";
import type { UsageContext } from "../../harness/models/usage/auth.ts";
import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";
import { UsageService } from "../../harness/models/usage/service.ts";
import type { UsageResetResult } from "../../protocol/session-actions.ts";
import { commandSignal } from "./commands.ts";

export class InteractiveUsage {
	private service = new UsageService();
	constructor(private session: WorkspaceSession, private show: (value: UsageSnapshot | "aborted") => void) {}

	private context(signal: AbortSignal): UsageContext {
		return { models: this.session.modelRuntime, signal: commandSignal(this.session, signal) };
	}

	private async load(context: UsageContext, refresh: boolean) {
		try { return await this.service.load(context, refresh); }
		catch (error) {
			if (!(error instanceof UsageRequestError) || error.code !== "aborted") throw error;
			return "aborted" as const;
		}
	}

	async view(refresh: boolean, signal: AbortSignal) {
		const context = this.context(signal);
		this.show(await this.load(context, refresh));
	}

	async consume(action: UsageResetRequest, signal: AbortSignal): Promise<UsageResetResult> {
		const context = this.context(signal);
		let outcome: UsageResetOutcome;
		try { outcome = await this.service.consumeCodexCredit(context, action); }
		catch (error) { throw new Error(resetFailure(error)); }
		const value = await this.load(context, true);
		if (value !== "aborted") this.show(value);
		return { outcome, refreshed: value !== "aborted" };
	}
}

function resetFailure(error: unknown): string {
	if (error instanceof UsageHttpError) return `重置请求返回 HTTP ${error.status}。请刷新用量后重试同一张卡。`;
	if (error instanceof UsageRequestError) {
		if (error.code === "auth") return "Codex 认证失败，请重新登录。";
		if (error.code === "busy") return "已有重置请求正在处理，请稍后再试。";
	}
	return "未能确认重置结果，卡片可能已使用。请刷新用量，或重试同一张卡以确认结果。";
}
