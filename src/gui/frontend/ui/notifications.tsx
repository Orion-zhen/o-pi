import { createContext, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { Collapsible, Toast } from "radix-ui";
import { ChevronDown, X } from "lucide-react";
import type { FeedbackTone } from "../../shared/protocol/events.ts";
import { FeedbackCopy, FeedbackDetails, FeedbackIcon } from "./feedback.tsx";
import { useTextOverflow } from "./use-text-overflow.ts";
import { fade, settle } from "./motion/transitions.ts";
import { Fade } from "./motion/animated.tsx";
import { IconButton } from "./icon-button.tsx";

const peek = 8;
const toastTransition = { ...fade.transition, layout: settle };

interface NotificationOptions { detailsMarkdown?: string; onShown?: () => void; session?: { id: string; open(): void } }
export interface Notification extends NotificationOptions { id: number; message: string; tone: FeedbackTone }
export const NotificationErrorContext = createContext<(error: unknown) => void>((error) => { throw error; });

export function useNotifications() {
	const [items, setItems] = useState<Notification[]>([]);
	const sequence = useRef(0);
	const notify = useCallback((message: string, tone: FeedbackTone, options?: NotificationOptions) => {
		const item = { id: ++sequence.current, message, tone, ...options };
		setItems((items) => {
			if (item.session) return [...items.filter((entry) => entry.session?.id !== item.session?.id), item];
			return items.some((entry) => !entry.session && entry.message === message && entry.tone === tone && entry.detailsMarkdown === item.detailsMarkdown) ? items : [...items, item];
		});
	}, []);
	const reportError = useCallback((error: unknown) => notify(error instanceof Error ? error.message : String(error), "error"), [notify]);
	const dismiss = useCallback((id: number) => setItems((items) => items.filter((item) => item.id !== id)), []);
	const dismissSessions = useCallback((ids: string[]) => setItems((items) => items.filter((item) => !item.session || !ids.includes(item.session.id))), []);
	return { items, notify, reportError, dismiss, dismissSessions };
}

export function Notifications({ items, dismiss, suspended }: {
	items: Notification[]; dismiss: (id: number) => void; suspended: boolean;
}) {
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const open = hovered || focused;
	return <Toast.Provider label="通知" swipeDirection="up">
		<div className="toast-layer"><Toast.Viewport className="toast-viewport" label="通知 ({hotkey})" data-open={open}
			style={{ paddingBlockEnd: open || suspended ? 0 : Math.min(Math.max(items.length - 1, 0), 2) * peek }}
			onPointerEnter={(event) => { if (event.pointerType !== "touch") setHovered(true); }} onPointerLeave={() => setHovered(false)}
			onFocus={() => setFocused(true)} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
			<AnimatePresence>
				{!suspended && items.map((item, i) => <NotificationToast key={item.id} item={item} depth={items.length - 1 - i}
					stackOpen={open} dismiss={() => dismiss(item.id)} />)}
			</AnimatePresence>
		</Toast.Viewport></div>
	</Toast.Provider>;
}

function subscribeWindowFocus(update: () => void) {
	window.addEventListener("blur", update);
	window.addEventListener("focus", update);
	return () => { window.removeEventListener("blur", update); window.removeEventListener("focus", update); };
}

function ToastCountdown({ expanded, dismiss }: { expanded: boolean; dismiss: () => void }) {
	const focused = useSyncExternalStore(subscribeWindowFocus, () => document.hasFocus());
	return <span aria-hidden="true" className="toast-countdown" data-expanded={expanded} data-paused={!focused || expanded}
		onAnimationEnd={dismiss} />;
}

function NotificationToast({ item, depth, stackOpen, dismiss }: {
	item: Notification; depth: number; stackOpen: boolean; dismiss: () => void;
}) {
	const behind = !stackOpen && depth > 0;
	const layer = stackOpen ? 0 : Math.min(depth, 2);
	const present = useIsPresent();
	const [expanded, setExpanded] = useState(false);
	const detailsButton = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (!item.onShown || !present || behind) return;
		const shown = item.onShown;
		const visible = () => { if (document.visibilityState === "visible") shown(); };
		visible();
		document.addEventListener("visibilitychange", visible);
		return () => document.removeEventListener("visibilitychange", visible);
	}, [item, present, behind]);
	const message = item.message.trim();
	const summary = message.replace(/[\r\n][\s\S]*/, "");
	const { ref, overflow } = useTextOverflow(summary);
	const hasDetails = expanded || item.detailsMarkdown !== undefined || summary !== message || overflow;
	const description = <Toast.Description asChild><motion.span layout="position" transition={settle} ref={ref} className="toast-message">{summary}</motion.span></Toast.Description>;
	return <Toast.Root forceMount asChild open={present} onOpenChange={(open) => { if (!open) dismiss(); }}
		onEscapeKeyDown={(event) => {
			if (!expanded) return;
			event.preventDefault(); setExpanded(false); detailsButton.current?.focus();
		}}
		duration={Infinity}>
		<Collapsible.Root asChild open={expanded} onOpenChange={setExpanded}>
		<motion.li {...fade} layout transition={toastTransition}
			animate={{ opacity: !stackOpen && depth > 2 ? 0 : 1, y: layer * peek, scale: 1 - layer * 0.05 }}
			style={{ order: -item.id, zIndex: item.id, transformOrigin: "center bottom" }}
			className="toast floating-surface" data-behind={behind} inert={!present || behind} aria-hidden={!present || behind}>
			<motion.span layout="position" transition={settle} className="toast-icon" data-tone={item.tone} aria-hidden="true"><FeedbackIcon tone={item.tone} /></motion.span>
			<div className="toast-content">
				{item.session ? <button type="button" className="toast-open" aria-label={`打开会话：${summary}`} onClick={item.session.open}>{description}</button> : description}
				<AnimatePresence initial={false} mode="popLayout">
					{expanded && <Collapsible.Content asChild forceMount><Fade layout="position" transition={toastTransition} className="toast-details">
						<FeedbackDetails message={item.message} detailsMarkdown={item.detailsMarkdown} />
					</Fade></Collapsible.Content>}
				</AnimatePresence>
			</div>
			<motion.div layout="position" transition={settle} className="toast-actions" role="group" aria-label="通知操作">
				{hasDetails && <>
					<Collapsible.Trigger asChild><IconButton ref={detailsButton} size="icon-xs" label={expanded ? "收起详情" : "展开详情"}>
						<motion.span className="inline-flex" animate={{ rotate: expanded ? 180 : 0 }} transition={settle}><ChevronDown /></motion.span>
					</IconButton></Collapsible.Trigger>
					<FeedbackCopy text={item.detailsMarkdown ?? item.message} iconOnly />
				</>}
				<Toast.Close asChild><IconButton size="icon-xs" label="关闭通知"><X /></IconButton></Toast.Close>
			</motion.div>
			{present && item.tone !== "error" && item.tone !== "warning" && <ToastCountdown expanded={expanded} dismiss={dismiss} />}
		</motion.li>
		</Collapsible.Root>
	</Toast.Root>;
}
