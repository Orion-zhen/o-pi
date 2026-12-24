import { useLayoutEffect, type RefObject } from "react";
import { animate, useMotionValue, useTransform, type MotionValue } from "motion/react";
import { settle } from "./transitions.ts";

export type SlideDrag = { distance: MotionValue<number>; width: number; closing: boolean };

export function useSlide(panel: RefObject<HTMLElement | null>, side: "left" | "right", open: boolean, drag?: SlideDrag, onClosed?: (() => void) | null) {
	const progress = useMotionValue(0);
	const x = useTransform(progress, [0, 1], [side === "left" ? "-100%" : "100%", "0%"]);
	useLayoutEffect(() => {
		if (drag && panel.current) {
			drag.width = panel.current.clientWidth;
			const move = (distance: number) => {
				const fraction = Math.min(1, Math.max(0, distance / drag.width));
				progress.set(drag.closing ? 1 - fraction : fraction);
			};
			move(drag.distance.get());
			return drag.distance.on("change", move);
		}
		const animation = animate(progress, open ? 1 : 0, { ...settle, onComplete: () => onClosed?.() });
		return () => animation.stop();
	}, [open, drag, progress, panel, onClosed]);
	return { x, progress };
}
