import { ChevronLeft } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { AnimatePresence, useIsPresent } from "motion/react";
import { Fade, Reveal } from "@/ui/motion/animated.tsx";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { PayloadQueryContext } from "@/connection/query-context.ts";
import { DisclosureMemory, DisclosureMemoryContext } from "@/ui/layout/disclosure-memory.ts";
import { Button } from "@/ui/controls/button.tsx";
import { subagentResponseModel } from "../../../../harness/tools/subagent/profiles/model.ts";
import { ContextUsage } from "@/features/chat/composer/context-usage.tsx";
import { SubagentModel } from "@/features/chat/tools/subagent-progress.tsx";
import { idleTranscript } from "../../../../client/chat/items.ts";
import { Transcript } from "@/features/chat/transcript/transcript.tsx";
import { useTranscriptScroll } from "@/features/chat/transcript/use-transcript-scroll.ts";
import type { ChatMessage } from "../../../../protocol/messages.ts";
import type { Query, ClientQueryResults } from "../../../../protocol/queries.ts";

export function SubagentTranscript({ runId, agent, query, close }: { runId: string; agent: string; query: Query; close(): void }) {
	const title = useId();
	const [memory] = useState(() => new DisclosureMemory());
	const [page, setPage] = useState<ClientQueryResults["subagentTranscript"]>();
	const [error, setError] = useState("");
	const back = useRef<HTMLButtonElement>(null);
	const scroll = useTranscriptScroll(runId, undefined);
	const present = useIsPresent();
	useEffect(() => {
		if (!present) return;
		back.current?.focus({ preventScroll: true });
		let disposed = false, timer: ReturnType<typeof setTimeout>;
		let messages: ChatMessage[] = [];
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
	return <section className="subagent-reader" aria-labelledby={title} onKeyDown={e => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); close(); } }}>
		<header className="subagent-reader-bar">
			<div className="subagent-identity">
				<div className="subagent-name">
					<Hint content="返回主会话" side="bottom"><Button variant="ghost" size="icon-sm" aria-label="返回主会话" ref={back} onClick={close}><ChevronLeft aria-hidden="true" /></Button></Hint>
					<h2 id={title}>{agent}</h2>
				</div>
				<SubagentModel model={model?.model} thinkingLevel={model?.thinkingLevel} />
			</div>
			{page && <ContextUsage snapshot={page} />}
		</header>
		<div className="subagent-reader-scroll" ref={scroll.scroll} onScroll={scroll.onScroll} onClickCapture={scroll.onClickCapture} onWheel={scroll.onWheel}
			onTouchStart={scroll.onTouchStart} onKeyDown={scroll.onKeyDown} onPointerDown={scroll.onPointerDown}>
			<div ref={scroll.content} className="relative"><PayloadQueryContext value={query}><DisclosureMemoryContext value={memory}>
				<AnimatePresence initial={false} mode="popLayout">
					{page ? <Fade key="page"><Transcript source={{ ...idleTranscript, ...page, streaming: page.live }} /></Fade>
						: !error && <Fade key="loading" role="status">正在读取子会话…</Fade>}
					{error && <Reveal key="error" role="alert">{error}</Reveal>}
				</AnimatePresence>
			</DisclosureMemoryContext></PayloadQueryContext></div>
		</div>
	</section>;
}
