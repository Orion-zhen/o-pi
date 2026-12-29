import { memo, useLayoutEffect, type CSSProperties } from "react";
import { animate, motion, transform, useMotionValue, useTransform } from "motion/react";
import { Crossfade, Reveal } from "@/ui/motion/animated.tsx";
import { useSummaryLabel } from "../../sessions/use-summary-label.ts";
import type { TranscriptReply } from "../../../../../client/chat/replies.ts";
import { breathingSegments } from "./breathing-segments.ts";
import { ReplyStatusLabel } from "./reply-status-label.tsx";
import { useReplyAnimation } from "./use-reply-animation.ts";
import "./reply-breathing.css";

const segments = breathingSegments.map((paths) => transform([0, 1], paths));
const segmentCount = segments.length;
const beatDuration = 0.75;
const duration = segmentCount * beatDuration;
const holdFraction = 0.16;
export const replyTiming: CSSProperties & { "--reply-beat-duration": string } = {
	"--reply-beat-duration": `${beatDuration}s`,
};
const beats = segments.flatMap((_, index) => [
	{ value: index, time: index / segmentCount },
	{ value: index, time: (index + holdFraction) / segmentCount },
]).concat({ value: segmentCount, time: 1 });
const values = beats.map((beat) => beat.value);
const times = beats.map((beat) => beat.time);

// 进度限定在 [0, segmentCount]，最后一帧使用最后一段的终点。
function shapeAt(progress: number): string {
	const index = Math.min(Math.floor(progress), segmentCount - 1);
	const segment = segments[index] as (position: number) => string;
	return segment(progress - index);
}

type BreathingProps = Pick<TranscriptReply, "pausing" | "compacting"> & {
	model: string | undefined;
	activity: TranscriptReply["process"]["active"];
};

export const ReplyBreathing = memo(function ReplyBreathing({ pausing, compacting, model, activity }: BreathingProps) {
	const summary = useSummaryLabel(compacting);
	const status = activity === "thinking" ? "正在思考" : activity === "tool" ? "正在调用工具" : "正在处理";
	const label = pausing ? "正在暂停" : summary ?? status;
	const { ref, playing } = useReplyAnimation<HTMLDivElement>();
	const progress = useMotionValue(0);
	const path = useTransform(progress, shapeAt);
	useLayoutEffect(() => {
		if (!playing) return;
		const animation = animate(progress, values, {
			duration, times, ease: [0.45, 0, 0.55, 1], repeat: Infinity, autoplay: false,
		});
		animation.time = (Number(document.timeline.currentTime) / 1000) % duration;
		animation.play();
		return () => animation.stop();
	}, [progress, playing]);

	return <Reveal ref={ref} className="reply-breathing" role="status" aria-label={model ? `${model} ${label}` : label}>
		<svg viewBox="0 0 40 40" aria-hidden="true" focusable="false">
			<motion.path d={path} fill="currentColor" />
		</svg>
		<span className="message-identity" aria-hidden="true">
			<Crossfade animateWidth value={model ?? ""}>{model && <strong>{model}</strong>}</Crossfade>
			<Crossfade value={summary && !pausing ? "summary" : label}>
				<ReplyStatusLabel active>{label}</ReplyStatusLabel>
			</Crossfade>
		</span>
	</Reveal>;
});
