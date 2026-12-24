import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { Hint } from "../floating/tooltip.tsx";

interface ResizeBounds { value: number; min: number; max: number; scale: number; pane?: Element }

export function measurePane(handle: HTMLElement, side: "left" | "right"): ResizeBounds {
	const pane = side === "left" ? handle.previousElementSibling : handle.nextElementSibling;
	if (!pane) throw new Error("调整手柄缺少相邻面板");
	const style = getComputedStyle(pane);
	return { pane, value: pane.getBoundingClientRect().width, min: parseFloat(style.minInlineSize), max: parseFloat(style.maxInlineSize), scale: side === "left" ? 1 : -1 };
}

/** 指针取消时撤销本次拖动，只有完成拖动或显式重置才持久化。 */
export function ResizeHandle({ label, axis = "x", value, measure, change, className = "", inert }: {
	label: string; axis?: "x" | "y"; value: number | undefined; measure: (handle: HTMLDivElement) => ResizeBounds; inert?: boolean;
	change: (value: number | undefined, persist: boolean) => void; className?: string;
}) {
	const element = useRef<HTMLDivElement>(null);
	const drag = useRef<{ start: number; bounds: ResizeBounds; original: number | undefined; latest: number | undefined }>(null);
	const [bounds, setBounds] = useState<ResizeBounds>({ value: 0, min: 0, max: 0, scale: 1 });
	const [dragging, setDragging] = useState(false);
	const updateBounds = useEffectEvent(() => { if (element.current) setBounds(measure(element.current)); });
	useLayoutEffect(() => {
		const parent = element.current?.parentElement;
		if (!parent) return;
		const observer = new ResizeObserver(updateBounds);
		observer.observe(parent);
		if (bounds.pane) observer.observe(bounds.pane);
		return () => observer.disconnect();
	}, [bounds.pane]);
	useLayoutEffect(() => updateBounds(), [value]);
	const finish = (commit: boolean) => {
		const current = drag.current;
		if (!current) return;
		drag.current = null;
		setDragging(false);
		delete document.body.dataset.guiResizing;
		if (!commit) change(current.original, false);
		else if (current.latest !== undefined) change(current.latest, true);
	};
	const cancel = useEffectEvent(() => finish(false));
	useEffect(() => () => cancel(), []);
	const clamp = (value: number, bounds: ResizeBounds) => Math.max(bounds.min, Math.min(bounds.max, value));
	return <Hint content="拖动调整 · 双击重置" disabled={dragging} followPointer side={axis === "x" ? "right" : "bottom"}><div ref={element} role="separator" aria-label={label} aria-orientation={axis === "x" ? "vertical" : "horizontal"}
		aria-valuemin={Math.round(bounds.min)} aria-valuemax={Math.round(bounds.max)} aria-valuenow={Math.round(bounds.value)}
		tabIndex={0} inert={inert} className={`resize-handle ${className}`} data-axis={axis} data-dragging={dragging} data-default={value === undefined ? "" : undefined}
		onDoubleClick={() => { finish(false); change(undefined, true); }}
		onPointerDown={(event) => {
			if (event.button !== 0) return;
			event.preventDefault();
			event.currentTarget.focus({ preventScroll: true });
			drag.current = { start: axis === "x" ? event.clientX : event.clientY, bounds: measure(event.currentTarget), original: value, latest: undefined };
			event.currentTarget.setPointerCapture(event.pointerId);
			setDragging(true);
			document.body.dataset.guiResizing = axis;
		}}
		onPointerMove={(event) => {
			const current = drag.current;
			if (!current) return;
			const delta = (axis === "x" ? event.clientX : event.clientY) - current.start;
			if (delta === 0 && current.latest === undefined) return;
			current.latest = clamp(current.bounds.value + delta * current.bounds.scale, current.bounds);
			change(current.latest, false);
		}}
		onPointerUp={(event) => { finish(true); event.currentTarget.releasePointerCapture(event.pointerId); }}
		onPointerCancel={() => finish(false)} onLostPointerCapture={() => finish(false)}
		onKeyDown={(event) => {
			if (event.key === "Escape") { finish(false); return; }
			if (event.key === "Home" || event.key === "Enter") {
				event.preventDefault(); change(undefined, true); return;
			}
			const negative = axis === "x" ? "ArrowLeft" : "ArrowUp";
			const positive = axis === "x" ? "ArrowRight" : "ArrowDown";
			if (event.key !== negative && event.key !== positive) return;
			event.preventDefault();
			const bounds = measure(event.currentTarget);
			change(clamp(bounds.value + (event.key === negative ? -10 : 10) * bounds.scale, bounds), true);
		}}
	/></Hint>;
}
