import { createContext, useCallback, useRef, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { Collapsible, Toast } from "radix-ui";
import { ChevronDown, X } from "lucide-react";
import type { FeedbackTone } from "../../../../protocol/events.ts";
import { FeedbackCopy, FeedbackDetails, FeedbackIcon } from "./feedback.tsx";
import { useTextOverflow } from "../layout/use-text-overflow.ts";
import { fade, settle, toastDrop, toastImpact } from "../motion/transitions.ts";
import { Fade } from "../motion/animated.tsx";
import { IconButton } from "../controls/icon-button.tsx";

const stackOffset = (layer: number) => `${layer * 0.5}rem`;

interface NotificationOptions { session?: { id: string; open(): void } }
interface Notification extends NotificationOptions { id: number; message: string; tone: FeedbackTone }
export const NotificationErrorContext = createContext<(error: unknown) => void>((error) => { throw error; });

export function useNotifications() {
	const [items, setItems] = useState<Notification[]>([]);
	const sequence = useRef(0);
	const notify = useCallback((message: string, tone: FeedbackTone, options?: NotificationOptions) => {
		const item = { id: ++sequence.current, message, tone, ...options };
		setItems((items) => {
			if (item.session) return [...items.filter((entry) => entry.session?.id !== item.session?.id), item];
			return items.some((entry) => !entry.session && entry.message === message && entry.tone === tone) ? items : [...items, item];
		});
	}, []);
	const reportError = useCallback((error: unknown) => notify(error instanceof Error ? error.message : String(error), "error"), [notify]);
	const dismiss = useCallback((id: number) => setItems((items) => items.filter((item) => item.id !== id)), []);
	const dismissSessions = useCallback((ids: ReadonlySet<string>) => setItems((items) => items.filter((item) => !item.session || !ids.has(item.session.id))), []);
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
			style={{ paddingBlockEnd: open || suspended ? 0 : stackOffset(Math.min(Math.max(items.length - 1, 0), 2)) }}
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
	const message = item.message.trim();
	const summary = message.replace(/[\r\n][\s\S]*/, "");
	const { ref, overflow } = useTextOverflow(summary);
	const hasDetails = expanded || summary !== message || overflow;
	return <Toast.Root forceMount asChild open={present} onOpenChange={(open) => { if (!open) dismiss(); }}
		onEscapeKeyDown={(event) => {
			if (!expanded) return;
			event.preventDefault(); setExpanded(false); detailsButton.current?.focus();
		}}
		duration={Infinity}>
		<Collapsible.Root asChild open={expanded} onOpenChange={setExpanded}>
		<motion.li layout initial={behind ? false : toastDrop.initial} transition={toastDrop.transition}
			animate={{ ...toastDrop.animate, opacity: !stackOpen && depth > 2 ? 0 : 1, y: stackOffset(layer), scale: 1 - layer * 0.05 }}
			exit={behind || expanded ? fade.exit : toastDrop.exit}
			style={{ order: -item.id, zIndex: item.id, transformOrigin: "center bottom" }}
			className="toast" data-behind={behind} inert={!present || behind} aria-hidden={!present || behind}>
			{item.session
				? <motion.button type="button" className="toast-surface floating-surface toast-open" animate={toastImpact}
					aria-label={`打开会话：${summary}`} onClick={item.session.open} />
				: <motion.div className="toast-surface floating-surface" animate={toastImpact} />}
			<div className="toast-body">
				<motion.span layout="position" transition={settle} className="toast-icon" data-tone={item.tone} aria-hidden="true"><FeedbackIcon tone={item.tone} /></motion.span>
				<Toast.Description asChild><motion.span layout="position" transition={settle} ref={ref} className="toast-message">{summary}</motion.span></Toast.Description>
				<AnimatePresence initial={false} mode="popLayout">
					{expanded && <Collapsible.Content asChild forceMount><Fade layout="position" transition={{ ...fade.transition, layout: settle }} className="toast-details">
						<FeedbackDetails message={item.message} />
					</Fade></Collapsible.Content>}
				</AnimatePresence>
				<motion.div layout="position" transition={settle} className="toast-actions" role="group" aria-label="通知操作">
					{hasDetails && <>
						<Collapsible.Trigger asChild><IconButton ref={detailsButton} size="icon-xs" label={expanded ? "收起详情" : "展开详情"}>
							<motion.span className="inline-flex" animate={{ rotate: expanded ? 180 : 0 }} transition={settle}><ChevronDown /></motion.span>
						</IconButton></Collapsible.Trigger>
						<FeedbackCopy text={item.message} iconOnly />
					</>}
					<Toast.Close asChild><IconButton size="icon-xs" label="关闭通知"><X /></IconButton></Toast.Close>
				</motion.div>
			</div>
			{present && item.tone !== "error" && item.tone !== "warning" && <ToastCountdown expanded={expanded} dismiss={dismiss} />}
		</motion.li>
		</Collapsible.Root>
	</Toast.Root>;
}
