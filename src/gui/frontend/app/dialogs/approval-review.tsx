import { useMemo, type ReactNode } from "react";
import { Bot, Plus, RotateCw } from "lucide-react";
import { AnimatePresence } from "motion/react";
import type { ReviewState } from "../../../../harness/tools/approval/review/dialog-types.ts";
import { RETRY_APPROVAL_REVIEW, type ApprovalContent } from "../../../../protocol/dialogs.ts";
import type { ResponseControls } from "./approval-actions.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";
import { Fade } from "@/ui/motion/animated.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/floating/popover.tsx";
import { useTextOverflow } from "@/ui/layout/use-text-overflow.ts";

function ReviewReason({ reason, label = "完整 AI 意见" }: { reason: string; label?: string }) {
	const { ref, overflow } = useTextOverflow(reason);
	return <>
		<div ref={ref} className="line-clamp-2">{reason}</div>
		{overflow && <Popover><PopoverTrigger asChild><IconButton label={label} size="icon-xs" className="group">
				<Plus aria-hidden="true" className="transition-transform group-aria-expanded:rotate-45" />
			</IconButton></PopoverTrigger>
			<PopoverContent side="top" align="end" aria-label={label} className="review-reason-detail" tabIndex={0}>{reason}</PopoverContent>
		</Popover>}
	</>;
}

export function ApprovalStatus({ review, deadline, respond, pending }: ResponseControls & { review: ReviewState | undefined; deadline: ReactNode }) {
	return <div className="relative" aria-live="polite"><AnimatePresence initial={false} mode="popLayout">
		{(review || deadline) && <Fade key={review?.kind ?? "deadline"} className="approval-status">
			{review && <div className="approval-review-copy">
				<Bot role="img" aria-label="AI 意见" className="size-(--icon-medium) shrink-0" />
				{review.kind === "ready" ? <ReviewReason reason={review.reason} />
					: review.kind === "running" ? <span className="animate-pulse">正在生成审批意见</span>
					: review.retryable ? <>
						<ReviewReason reason={`审批意见生成失败：${review.error}`} label="完整错误信息" />
						<IconButton label="重新生成审批意见" size="icon-xs" disabled={pending} onClick={() => respond(RETRY_APPROVAL_REVIEW)}>
							<RotateCw aria-hidden="true" />
						</IconButton>
					</> : "无法获取意见，请手动决定"}
			</div>}
			{deadline && <div className="approval-deadline" aria-live="off">{deadline}</div>}
		</Fade>}
	</AnimatePresence></div>;
}

export function ChoiceButton({ option: { value, label }, review, respond, pending }: ResponseControls & { option: ApprovalContent["options"][number]; review: ReviewState | undefined }) {
	const candidate = Boolean(review) && (value === "Allow once" || value === "Deny");
	const ready = review?.kind === "ready" && value === (review.decision === "allow" ? "Allow once" : "Deny") ? review : undefined;
	const style = useMemo(() => ready && ready.end !== null ? { animationDuration: `${ready.end - ready.start}ms`, animationDelay: `${-Math.max(0, Date.now() - ready.start)}ms` } : undefined, [ready?.start, ready?.end]);
	return <Button variant="outline" className="approval-choice" data-suggested={Boolean(ready)} data-auto-apply={style ? true : undefined} style={style}
		aria-description={ready ? `AI 建议${label}${style ? "，进度填满后自动采纳" : ""}` : undefined} disabled={pending} onClick={() => respond(value)}>
		{candidate && <span className="approval-choice-icon" aria-hidden="true">{ready && <Bot />}</span>}<span>{label}</span>
	</Button>;
}
