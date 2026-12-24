import { useRef, useState, type TouchEvent } from "react";
import { motionValue } from "motion/react";
import type { SlideDrag } from "@/ui/motion/use-slide.ts";

type Side = "left" | "right";
type Swipe = SlideDrag & { side: Side; direction: number };

function swipeArea(target: EventTarget) {
	if (!(target instanceof Element) || target.closest("input, textarea, [contenteditable], [role=slider]")) return;
	for (let node: Element | null = target; node; node = node.parentElement) {
		if (node.matches(".transcript-shell")) return "chat";
		if (node.matches(".mobile-sidebar")) return "left";
		if (node.matches(".session-sidebar")) return "right";
		if (node.scrollWidth > node.clientWidth && /auto|scroll/.test(getComputedStyle(node).overflowX)) return;
	}
}

export function useSidebarSwipe(enabled: boolean, setDrawer: (open: boolean) => void, setInspector?: (open: boolean) => void) {
	const [drag, setDrag] = useState<Swipe>();
	const start = useRef<{ x: number; y: number; area: "chat" | Side; swipe?: Swipe }>(null);

	function finish(cancel: boolean) {
		const swipe = start.current?.swipe;
		start.current = null;
		if (!swipe) return;
		setDrag(undefined);
		if (cancel) return;
		const { distance, width, closing } = swipe;
		const projected = distance.get() + distance.getVelocity() * 0.15;
		const open = closing ? projected < width / 2 : projected > width / 2;
		if (swipe.side === "left") setDrawer(open);
		else setInspector?.(open);
	}

	function onTouchStart({ target, touches }: TouchEvent) {
		const touch = touches[0];
		if (!touch || touches.length > 1) return finish(true);
		const area = swipeArea(target);
		if (area) start.current = { x: touch.clientX, y: touch.clientY, area };
	}

	function onTouchMove({ touches }: TouchEvent) {
		const origin = start.current;
		const touch = touches[0];
		if (!origin || !touch) return;
		const dx = touch.clientX - origin.x;
		if (origin.swipe) return origin.swipe.distance.set(dx * origin.swipe.direction);
		const dy = touch.clientY - origin.y;
		if (Math.hypot(dx, dy) < 10) return;
		if (Math.abs(dx) < Math.abs(dy) * 1.5 || window.getSelection()?.type === "Range") return finish(true);
		const opening = dx > 0 ? "left" : "right";
		const side = origin.area === "chat" ? opening : origin.area;
		if (origin.area === opening || (side === "right" && !setInspector)) return finish(true);
		origin.swipe = { side, direction: Math.sign(dx), closing: origin.area !== "chat", width: 0, distance: motionValue(Math.abs(dx)) };
		setDrag(origin.swipe);
	}

	return {
		left: drag?.side === "left" ? drag : undefined,
		right: drag?.side === "right" ? drag : undefined,
		handlers: (enabled || drag) && { onTouchStart, onTouchMove, onTouchEnd: () => finish(!enabled), onTouchCancel: () => finish(true) },
	};
}
