import { createContext, useContext, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useInView } from "motion/react";
import type { HistoryEntry } from "../../../../../protocol/messages.ts";
import type { Send } from "@/connection/connection.ts";
import { CollapseBody, ContentVisible } from "@/ui/layout/collapsible.tsx";
import { EntryActions } from "../../sessions/entry-actions.tsx";
import { entryMessage, hasEntryActions, type EntryMessage } from "../../../../../client/chat/session-tree.ts";
import { PrepareRowActions } from "../transcript/transcript-navigation.tsx";

interface Actions {
	entries: ReadonlyMap<string, HistoryEntry>;
	root: RefObject<HTMLDivElement | null>;
	visible: boolean;
	send: Send;
}
const MessageActionsContext = createContext<Actions | null>(null);

export function MessageActionsProvider({ entries, visible, send, root, children }: Omit<Actions, "send"> & { send: Send | undefined; children: ReactNode }) {
	const value = useMemo(() => send ? { entries, visible, send, root } : null, [entries, visible, send, root]);
	return <MessageActionsContext value={value}>{children}</MessageActionsContext>;
}

export function MessageFooter({ entryId, children }: { entryId: string | undefined; children?: ReactNode }) {
	const actions = useContext(MessageActionsContext);
	const entry = entryId === undefined ? undefined : actions?.entries.get(entryId);
	const message = entry && entryMessage(entry);
	if (!actions || !entry || !message || !hasEntryActions(message)) return <div className="message-footer">{children}</div>;
	return <LazyEntryActions key={entry.id} actions={actions} entry={entry} message={message}>{children}</LazyEntryActions>;
}

function LazyEntryActions({ actions: { root, visible, send }, entry, message, children }: {
	actions: Actions; entry: HistoryEntry; message: EntryMessage; children: ReactNode;
}) {
	const footer = useRef<HTMLDivElement>(null);
	const near = useInView(footer, { root, margin: "75% 0px" });
	const prepare = useContext(PrepareRowActions);
	const expanded = useContext(ContentVisible);
	const [mounted, setMounted] = useState(false);
	// 滚出视口保留焦点、草稿和弹窗，只在操作栏退场后卸载。
	if (!mounted && visible && expanded && (near || prepare)) setMounted(true);
	return <div ref={footer} className="message-footer">
		<CollapseBody className="message-actions-slot" open={visible} onTransitionEnd={event => {
			if (!visible && event.target === event.currentTarget && event.propertyName === "grid-template-rows") setMounted(false);
		}}>
			<div className="message-actions">{mounted && <EntryActions entry={entry} message={message} send={send} />}</div>
		</CollapseBody>
		{children}
	</div>;
}
