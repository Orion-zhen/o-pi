import { useState } from "react";
import { AnimatePresence } from "motion/react";
import { Trash2 } from "lucide-react";
import type { QueuedMessage } from "../../../../../harness/session/turn/input.ts";
import type { SessionSnapshot } from "../../../../../protocol/session-snapshot.ts";
import { ListItem } from "@/ui/motion/animated.tsx";
import { AnimatedNumber } from "@/ui/motion/animated-number.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/layout/collapsible.tsx";
import { IconButton } from "@/ui/controls/icon-button.tsx";

function QueueRows({ messages, label }: { messages: readonly QueuedMessage[]; label: string }) {
	return <AnimatePresence initial={false} mode="popLayout">
		{messages.map(({ text, id }) => <ListItem key={id} exit={{ opacity: 0, x: -4 }}>
			<div className="queue-item"><span className="queue-kind">{label}</span><span className="queue-message">{text || "（无文本）"}</span></div>
		</ListItem>)}
	</AnimatePresence>;
}

export function QueuedMessages({ queue, compact, clear }: { queue: SessionSnapshot["queue"]; compact: boolean; clear: () => void }) {
	const [expanded, setExpanded] = useState<boolean>();
	return <Collapsible open={expanded ?? !compact} onOpenChange={setExpanded} className="queue">
		<div className="queue-heading">
			<CollapsibleTrigger>待发送消息 (<AnimatedNumber value={queue.steering.length + queue.followUp.length} />)</CollapsibleTrigger>
			<IconButton label="清空队列" onClick={(event) => { event.preventDefault(); clear(); }}><Trash2 /></IconButton>
		</div>
		<CollapsibleContent>
			<ol className="queue-list" aria-label="待发送消息">
				<QueueRows messages={queue.steering} label="引导" />
				<QueueRows messages={queue.followUp} label="跟进" />
			</ol>
		</CollapsibleContent>
	</Collapsible>;
}
