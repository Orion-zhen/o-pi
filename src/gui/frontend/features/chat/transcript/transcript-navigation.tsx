import { createContext, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode } from "react";
import { Fade } from "@/ui/motion/animated.tsx";
import { fade } from "@/ui/motion/transitions.ts";

function adjacentRow(from: Element | null, direction: "up" | "down") {
	while (from) {
		from = direction === "up" ? from.previousElementSibling : from.nextElementSibling;
		if (from instanceof HTMLElement && from.matches(".transcript-row:not([inert])")) return from;
	}
}

function focusRow(row: HTMLElement) {
	row.focus({ preventScroll: true });
	row.scrollIntoView({ block: "nearest" });
}

function edgeControl(row: HTMLElement, edge: "first" | "last") {
	const items = Array.from(row.querySelectorAll<HTMLElement>("a[href], button, input, textarea, select, summary, [tabindex]"));
	const available = (item: HTMLElement) => item.tabIndex >= 0 && !item.matches(":disabled")
		&& !item.closest("[inert]") && item.checkVisibility({ visibilityProperty: true });
	return edge === "first" ? items.find(available) : items.findLast(available);
}

export const PrepareRowActions = createContext(false);

export function NavigableRow({ index, animate, children }: { index: number; animate: boolean; children: ReactNode }) {
	const [prepare, setPrepare] = useState(false);
	return <Fade initial={animate ? fade.initial : false} className="transcript-row" data-first={index === 0}
		role="article" tabIndex={-1} aria-label={`消息 ${index + 1}`} aria-description="上下键浏览，回车进入操作，Esc 返回消息"
		onFocus={({ target, currentTarget }) => {
			// Home、End 跳到离屏消息后，下一次回车前就要有可聚焦的控件。
			if (target === currentTarget && !edgeControl(currentTarget, "first")) setPrepare(true);
		}} onBlur={() => setPrepare(false)}>
		<PrepareRowActions value={prepare}>{children}</PrepareRowActions>
	</Fade>;
}

export function TranscriptNavigation({ children }: { children: ReactNode }) {
	const last = useRef<HTMLElement | null>(null);
	const start = useRef<HTMLSpanElement>(null);
	const end = useRef<HTMLSpanElement>(null);

	function onFocus({ currentTarget: root, target, relatedTarget }: FocusEvent<HTMLDivElement>) {
		if (target !== start.current && target !== end.current) {
			const row = target.closest<HTMLElement>(".transcript-row");
			if (row?.parentElement === root) last.current = row;
			return;
		}
		if (root.contains(relatedTarget)) return;
		const row = last.current;
		if (row?.parentElement === root && !row.inert) return focusRow(row);
		const latest = adjacentRow(end.current, "up");
		if (latest) focusRow(latest);
	}

	function handleTab(event: KeyboardEvent, row: HTMLElement) {
		const { target, shiftKey } = event;
		if (target !== row && target !== edgeControl(row, shiftKey ? "first" : "last")) return;
		// 从边界交还浏览器处理 Tab，跳过其他消息的操作。
		(shiftKey ? start : end).current?.focus({ preventScroll: true });
	}

	function handleRowKey(event: KeyboardEvent, row: HTMLElement) {
		let next: HTMLElement | undefined;
		switch (event.key) {
			case "Home": next = adjacentRow(start.current, "down"); break;
			case "End": next = adjacentRow(end.current, "up"); break;
			case "ArrowUp": next = adjacentRow(row, "up"); break;
			case "ArrowDown": next = adjacentRow(row, "down"); break;
			case "Enter":
				event.preventDefault();
				edgeControl(row, "first")?.focus();
				return;
			default: return;
		}
		event.preventDefault();
		if (next) focusRow(next);
	}

	function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (event.defaultPrevented || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
		const { target, key, shiftKey } = event;
		if (!(target instanceof HTMLElement) || (shiftKey && key !== "Tab")) return;
		const row = target.closest<HTMLElement>(".transcript-row");
		if (row?.parentElement !== event.currentTarget) return;
		if (key === "Tab") return handleTab(event, row);
		if (target === row) return handleRowKey(event, row);
		if (key !== "Escape" || target.matches("input, textarea, [contenteditable=true]")) return;
		event.preventDefault();
		event.stopPropagation();
		row.focus({ preventScroll: true });
	}

	return <div className="transcript-rows" onKeyDown={onKeyDown} onFocus={onFocus}>
		<span className="sr-only" tabIndex={0} ref={start} data-focus-entry aria-label="浏览消息" />
		{children}
		<span className="sr-only" tabIndex={0} ref={end} aria-label="浏览消息" />
	</div>;
}
