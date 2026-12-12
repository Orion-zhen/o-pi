import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronRight, X } from "lucide-react";
import type { SessionNotice } from "../../../../../harness/runtime/presentation/protocol/state.ts";
import { clean } from "@/ui/content/format.ts";
import { Reveal } from "@/ui/motion/animated.tsx";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { fade } from "@/ui/motion/transitions.ts";

export interface NoticeGroup {
	anchor: number;
	latestId: string;
	notices: SessionNotice[];
}

/** 同一锚点到达的连续通知合成一组。 */
export function groupNotices(notices: SessionNotice[]): NoticeGroup[] {
	const groups: NoticeGroup[] = [];
	for (const notice of notices) {
		const last = groups[groups.length - 1];
		if (last?.anchor === notice.anchor) {
			last.notices.push(notice);
			last.latestId = notice.id;
		} else groups.push({ anchor: notice.anchor, latestId: notice.id, notices: [notice] });
	}
	return groups;
}

/** 时间线内联通知组：位于末尾时展开，后续消息到达后自动折叠。 */
export function NoticeGroupView({ group, live, clear }: { group: NoticeGroup; live: boolean; clear: (ids: string[]) => void }) {
	const [open, setOpen] = useState(live);
	useEffect(() => { setOpen(live); }, [group.latestId, live]);
	return <NoticeGroupContent group={group} clear={clear} open={open} onOpenChange={setOpen} />;
}

export function NoticeGroupContent({ group, clear, open, onOpenChange }: {
	group: NoticeGroup; clear: (ids: string[]) => void; open: boolean; onOpenChange: (open: boolean) => void;
}) {
	return <Reveal>
		<Collapsible className="notices" open={open} onOpenChange={onOpenChange}>
			<div className="notices-header">
				<CollapsibleTrigger className="disclosure-trigger"><ChevronRight className="disclosure-chevron" aria-hidden="true" />通知 ({group.notices.length})</CollapsibleTrigger>
				<IconButton label="清除通知" onClick={() => clear(group.notices.map((notice) => notice.id))}><X /></IconButton>
			</div>
			<CollapsibleContent>
				<AnimatePresence initial={false}>{group.notices.map((notice) => <motion.pre {...fade} className={notice.type} key={notice.id}>{clean(notice.text)}</motion.pre>)}</AnimatePresence>
			</CollapsibleContent>
		</Collapsible>
	</Reveal>;
}
