import { useSecondsUntil } from "@/ui/use-seconds-until.ts";
import type { SessionSnapshot } from "../../../../harness/runtime/presentation/protocol/state.ts";

export function useSummaryLabel(summary: SessionSnapshot["compacting"]) {
	const seconds = useSecondsUntil(summary ? summary.retry?.retryAt ?? null : null);
	if (!summary) return;
	const branch = summary.kind === "branchSummary";
	const { retry } = summary;
	if (!retry) return branch ? "正在总结分支" : "正在压缩上下文";
	const progress = `${retry.attempt}/${retry.maxAttempts}`;
	if (seconds === null) return `正在重新${branch ? "总结分支" : "压缩上下文"} · ${progress}`;
	return `${branch ? "分支总结" : "上下文压缩"}失败，${seconds > 0 ? seconds + " 秒后" : "即将"}重试 · ${progress}`;
}
