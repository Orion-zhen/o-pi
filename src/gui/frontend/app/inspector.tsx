import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { motion } from "motion/react";
import { fade, settle } from "@/ui/motion/transitions.ts";
import { useSlide, type SlideDrag } from "@/ui/motion/use-slide.ts";
import type { useInspector } from "./use-inspector.ts";

export function Inspector({ inspector, docked, drag, children }: {
	inspector: ReturnType<typeof useInspector>; docked: boolean; drag: SlideDrag | undefined; children: ReactNode;
}) {
	const { overlay, dismissOverlay, open } = inspector;
	const panel = useRef<HTMLElement>(null);
	const { x } = useSlide(panel, "right", overlay, drag);
	const trigger = useRef<HTMLElement | null>(null);
	useLayoutEffect(() => {
		const element = panel.current;
		if (!element) return;
		const active = document.activeElement;
		const fallback = element.parentElement?.querySelector<HTMLButtonElement>(".inspector-toggle");
		if (overlay) {
			trigger.current = active instanceof HTMLElement && active.closest(".main-panel, .sidebar") ? active : fallback ?? null;
			if (!element.contains(active)) element.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
		} else if (!open && (trigger.current || element.contains(active))) {
			(trigger.current?.isConnected ? trigger.current : fallback)?.focus({ preventScroll: true });
		}
		if (!overlay) trigger.current = null;
	}, [open, overlay]);
	useEffect(() => {
		if (!overlay) return;
		const back = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
			event.preventDefault();
			dismissOverlay();
		};
		window.addEventListener("keydown", back);
		return () => window.removeEventListener("keydown", back);
	}, [overlay, dismissOverlay]);
	return <motion.aside ref={panel} className="session-sidebar" data-focus-region aria-label="会话信息" inert={!open} aria-hidden={!open}
		style={{ x: docked ? "0%" : x }} initial={false} animate={{ "--span": open ? 1 : 0, opacity: open || drag ? 1 : 0 }}
		transition={{ ...settle, opacity: fade.transition }}>
		{children}
	</motion.aside>;
}
