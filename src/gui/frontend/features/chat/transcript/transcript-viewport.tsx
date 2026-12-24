import type { ReactNode } from "react";
import { ArrowDown } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { Fade } from "@/ui/motion/animated.tsx";
import { Button } from "@/ui/controls/button.tsx";
import { FeedbackHighlight } from "@/ui/feedback/feedback-highlight.tsx";
import type { useTranscriptScroll } from "./use-transcript-scroll.ts";

export function TranscriptViewport({ transcript, sessionId, onLatest, children }: {
	transcript: ReturnType<typeof useTranscriptScroll>; sessionId: string | null; onLatest?(): void; children: ReactNode;
}) {
	return <>
		<div className="transcript" ref={transcript.scroll} onScroll={transcript.onScroll} onClickCapture={transcript.onClickCapture}
			onWheel={transcript.onWheel} onTouchStart={transcript.onTouchStart} onPointerDown={transcript.onPointerDown} onKeyDown={transcript.onKeyDown}>
			<div className="transcript-content" ref={transcript.content} key={sessionId}>
				{transcript.highlight && <FeedbackHighlight key={transcript.highlight.key} style={transcript.highlight.bounds} />}
				{children}
			</div>
		</div>
		<AnimatePresence initial={false}>
			{transcript.showLatest && <Fade className="jump-latest-region">
				<Button variant="ghost" size="sm" className="jump-latest rounded-full" onClick={() => { onLatest?.(); transcript.toLatest(); }}>
					<span className="floating-surface flex items-center gap-[inherit] rounded-full border px-[0.75em] py-[0.4em] transition-colors"><ArrowDown />回到最新</span>
				</Button>
			</Fade>}
		</AnimatePresence>
	</>;
}
