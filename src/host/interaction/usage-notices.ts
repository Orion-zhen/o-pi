import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import { milliseconds } from "../../harness/platform/time.ts";
import type { SessionManager } from "../../harness/session/history/manager.ts";
import type { UsageEntry } from "../../harness/session/history/types.ts";
import type { WorkspaceSession } from "../../harness/session/workspace-session.ts";

function promptTokens(usage: Usage) {
	return usage.input + usage.cacheRead + usage.cacheWrite;
}

function money(cost: number, minimumFractionDigits = 2) {
	return cost.toLocaleString("zh-CN", { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol",
		minimumFractionDigits, maximumFractionDigits: 6 });
}

interface PreviousRequest {
	tokens: number;
	provider: string;
	model: string;
	timestamp: number;
	reportedCache: boolean;
}

function servedModel(request: AssistantMessage | UsageEntry) {
	return "kind" in request ? request.model : request.responseModel ?? request.model;
}

function cacheMiss(session: WorkspaceSession, previous: PreviousRequest, message: AssistantMessage) {
	const { thresholds } = session.settingsManager.notices;
	const { usage, provider, model } = message;
	if (!previous.reportedCache && !usage.cacheRead && !usage.cacheWrite) return;
	const missed = Math.min(previous.tokens, promptTokens(usage)) - usage.cacheRead;
	if (missed <= thresholds.cache_miss_noise_tokens) return;

	// 未命中的部分按本轮输入和缓存写入的混合单价计费。完全未命中时用模型标价估算读取单价。
	const paid = (usage.cost.input + usage.cost.cacheWrite) / (usage.input + usage.cacheWrite);
	const read = usage.cacheRead ? usage.cost.cacheRead / usage.cacheRead
		: (session.modelRuntime.getModel(provider, model)?.cost.cacheRead ?? 0) / 1_000_000;
	const extra = missed * Math.max(0, paid - read);
	if (missed < thresholds.cache_miss_tokens && extra < thresholds.cache_miss_cost_usd) return;

	const idle = Math.max(0, message.timestamp - previous.timestamp);
	const duration = idle >= 60_000 ? `${Math.round(idle / 60_000)} 分钟` : `${Math.round(idle / 1000)} 秒`;
	const cause = provider !== previous.provider || servedModel(message) !== previous.model ? "切换模型后"
		: idle >= milliseconds(thresholds.cache_idle_seconds) ? `空闲 ${duration}后` : "";
	const cost = extra >= thresholds.display_cost_usd ? `，预计多付 ${money(extra)}` : "";
	return `${cause}缓存未命中，${missed.toLocaleString("zh-CN")} token 重新计费${cost}`;
}

function warmingNotice(manager: SessionManager, entry: UsageEntry) {
	let total = entry.usage.cost.total;
	let count = 1;
	let parentId = entry.parentId;
	while (parentId) {
		const parent = manager.getEntry(parentId);
		if (parent?.type !== "usage" || parent.kind !== "cache_warm" || parent.note !== entry.note) break;
		total += parent.usage.cost.total;
		count++;
		parentId = parent.parentId;
	}
	const note = entry.note ? `（${entry.note}）` : "";
	return `缓存保温${note}${count > 1 ? `连续 ${count} 次累计` : ""}费用 ${money(total, 3)}`;
}

export function observeUsageNotices(session: WorkspaceSession, notify: (message: string) => void) {
	let previous: PreviousRequest | undefined;
	function remember(request: AssistantMessage | UsageEntry) {
		const { usage, provider } = request;
		const tokens = promptTokens(usage);
		if (!tokens) return;
		const warming = "kind" in request;
		previous = { tokens, provider, model: servedModel(request), timestamp: warming ? Date.parse(request.timestamp) : request.timestamp,
			reportedCache: warming || usage.cacheRead + usage.cacheWrite > 0 || previous?.reportedCache === true };
	}

	// 恢复会话只重建基线，不重发历史提示。即使中途打开提示，也能比较上次请求。
	for (const entry of session.sessionManager.getEntries()) {
		if (entry.type === "compaction" || entry.type === "branch_summary") previous = undefined;
		else if (entry.type === "usage" && entry.kind === "cache_warm") remember(entry);
		else if (entry.type === "message" && entry.message.role === "assistant") remember(entry.message);
	}

	return session.subscribe(event => {
		if (event.type !== "message_end" && event.type !== "entry_appended") return;
		const notices = session.settingsManager.notices;
		if (event.type === "message_end") {
			if (event.message.role !== "assistant") return;
			const text = notices.cache_misses && previous && cacheMiss(session, previous, event.message);
			remember(event.message);
			if (text) notify(text);
			return;
		}
		const { entry } = event;
		if (entry.type === "usage" && entry.kind === "cache_warm") {
			remember(entry);
			if (notices.cache_warming) notify(warmingNotice(session.sessionManager, entry));
		} else if (entry.type === "compaction" || entry.type === "branch_summary") {
			previous = undefined;
			const { usage } = entry;
			if (!notices.compaction_costs || !usage) return;
			const label = entry.type === "compaction" ? "上下文压缩" : "分支摘要";
			const tokens = promptTokens(usage) + usage.output;
			const cost = usage.cost.total >= notices.thresholds.display_cost_usd ? `，约 ${money(usage.cost.total)}` : "";
			notify(`${label}计费 ${tokens.toLocaleString("zh-CN")} token${cost}`);
		}
	});
}
