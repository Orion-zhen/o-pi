import { ChevronLeft } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, useIsPresent } from "motion/react";
import { Fade, Reveal } from "@/ui/motion/animated.tsx";
import { Hint } from "@/ui/tooltip.tsx";
import { GuiQueryContext } from "@/connection/query-context.ts";
import { DisclosureMemory, DisclosureMemoryContext } from "@/ui/disclosure-memory.ts";
import { Button } from "@/ui/button.tsx";
import { subagentResponseModel } from "../../../harness/tools/subagent/profiles/model.ts";
import { SubagentModel } from "@/features/chat/tools/subagent-progress.tsx";
import { Transcript } from "@/features/chat/transcript/transcript.tsx";
import { useTranscriptScroll } from "@/features/chat/transcript/use-transcript-scroll.ts";
import type { GuiMessage } from "../../shared/messages/types.ts";
import type { Query, GuiQueryResults } from "../../shared/protocol/queries.ts";

const pruned = new Set<string>();
export function SubagentTranscript({ runId, agent, query, close }: { runId: string; agent: string; query: Query; close(): void }) {
	const title = useId();
	const [memory] = useState(() => new DisclosureMemory());
	const [page, setPage] = useState<GuiQueryResults["subagentTranscript"]>();
	const [error, setError] = useState("");
	const back = useRef<HTMLButtonElement>(null);
	const scroll = useTranscriptScroll(runId, undefined);
	const present = useIsPresent();
	useEffect(() => {
		if (!present) return;
		back.current?.focus({ preventScroll: true });
		let disposed = false, timer: ReturnType<typeof setTimeout>;
		let messages: GuiMessage[] = [];
		async function read() {
			try {
				const next = await query({ query: "subagentTranscript", runId, offset: messages.length });
				if (disposed) return;
				messages = !next.live ? next.messages : next.messages.length ? messages.concat(next.messages) : messages;
				setPage({ ...next, messages });
				if (next.live) timer = setTimeout(read, 200);
			} catch (e) { if (!disposed) setError(String(e)); }
		}
		void read();
		return () => { disposed = true; clearTimeout(timer); };
	}, [runId, query, present]);
	const last = page?.messages.findLast(message => message.role === "assistant");
	const previous = last && subagentResponseModel(last);
	const model = page?.streamingMessage ? subagentResponseModel(page.streamingMessage, previous) : previous;
	return <section className="subagent-reader" aria-labelledby={title} onKeyDown={e => { if (e.key === "Escape") close(); }}>
		<header className="subagent-reader-bar subagent-identity"><div className="subagent-name">
			<Hint content="返回主会话" side="bottom"><Button variant="ghost" size="icon-sm" aria-label="返回主会话" ref={back} onClick={close}><ChevronLeft aria-hidden="true" /></Button></Hint>
			<h2 id={title}>{agent}</h2></div>
			<SubagentModel model={model?.model} thinkingLevel={model?.thinkingLevel} /></header>
		<div className="subagent-reader-scroll" ref={scroll.scroll} onScroll={scroll.onScroll} onClickCapture={scroll.onClickCapture} onWheel={scroll.onWheel}
			onTouchStart={scroll.onTouchStart} onKeyDown={scroll.onKeyDown} onPointerDown={scroll.onPointerDown}>
			<div ref={scroll.content} className="relative"><GuiQueryContext value={query}><DisclosureMemoryContext value={memory}>
				<AnimatePresence initial={false} mode="popLayout">
					{page ? <Fade key="page"><Transcript source={{ ...page, streaming: page.live, models: [], retrying: false, compacting: false }} entryIds={[]} groups={[]}
						tail={page.messages.length} clear={() => {}} prunedToolCallIds={pruned} /></Fade>
						: !error && <Fade key="loading" role="status">正在读取子会话…</Fade>}
					{error && <Reveal key="error" role="alert">{error}</Reveal>}
				</AnimatePresence>
			</DisclosureMemoryContext></GuiQueryContext></div>
		</div>
	</section>;
}
