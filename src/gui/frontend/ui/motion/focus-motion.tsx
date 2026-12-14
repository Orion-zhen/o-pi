import { motion } from "motion/react";
import { useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { focusMotion } from "./transitions.ts";

const focusGroup = '[role="toolbar"], [role="tablist"], [role="radiogroup"], [role="dialog"], [data-focus-region], .transcript-rows, .session-tree';

function focusTarget() {
	const active = document.activeElement;
	if (!(active instanceof HTMLElement) || !active.matches(":focus-visible:not(.outline-hidden, .picker-options button)")) return;
	const row = active.matches(".overlay-list-row > [data-list-entry]") ? active.parentElement : null;
	const search = active.matches("input") ? active.closest<HTMLElement>(".session-search") : null;
	const element = row ?? search ?? active;
	const style = getComputedStyle(element);
	if (!row && style.outlineStyle !== "solid") return;

	// 列表和时间线在内容层内移动，沿用滚动容器的裁切边界。
	const list = row?.closest("[data-index]")?.parentElement;
	const host = list ?? element.closest<HTMLElement>(".transcript-content") ?? document.body;
	return {
		element, host, fill: Boolean(row), group: list ?? element.closest(focusGroup),
		shape: {
			outlineWidth: style.outlineWidth, outlineOffset: style.outlineOffset,
			borderTopLeftRadius: style.borderTopLeftRadius, borderTopRightRadius: style.borderTopRightRadius,
			borderBottomLeftRadius: style.borderBottomLeftRadius, borderBottomRightRadius: style.borderBottomRightRadius,
		},
	};
}

type Target = NonNullable<ReturnType<typeof focusTarget>>;

function measure({ element, host, shape }: Target) {
	const { left, top, width, height } = element.getBoundingClientRect();
	const origin = host === document.body ? null : host.getBoundingClientRect();
	return { ...shape, x: left - (origin?.left ?? 0), y: top - (origin?.top ?? 0), width, height };
}

type Box = ReturnType<typeof measure>;

function adjacent(a: Box, b: Box) {
	const dx = Math.abs(a.x + a.width / 2 - b.x - b.width / 2);
	const dy = Math.abs(a.y + a.height / 2 - b.y - b.height / 2);
	return Math.max(a.width, b.width) <= 2 * Math.min(a.width, b.width)
		&& Math.max(a.height, b.height) <= 2 * Math.min(a.height, b.height)
		&& Math.hypot(dx, dy) <= 240
		&& dx <= (a.width + b.width) / 2 + 16 && dy <= (a.height + b.height) / 2 + 16;
}

type Indicator = { id: number; target: Target; box: Box; from?: Box; leaving?: boolean };

export function FocusMotion() {
	const [indicators, setIndicators] = useState<Indicator[]>([]);
	useLayoutEffect(() => {
		let current: Target | undefined;
		let id = 0;
		const update = (event: FocusEvent) => {
			// 焦点转交给其他控件时只处理最终落点，跳过时间线的 Tab 边界。
			if (event.type === "focusout" && event.relatedTarget) return;
			if (event.type === "focusin" && event.target instanceof Element && event.target.matches(".transcript-rows > .sr-only")) return;
			const previous = current;
			const next = focusTarget();
			if (next?.element === previous?.element) return;
			current = next;
			const from = previous?.element.isConnected && measure(previous);
			const box = next && measure(next);
			// 同组复用节点，连续按键时由 Motion 从当前位置转向。
			if (previous && from && next && box && previous.host === next.host && previous.group === next.group
				&& !previous.element.contains(next.element) && !next.element.contains(previous.element) && adjacent(from, box)) {
				setIndicators([{ id, target: next, box, from }]);
				return;
			}
			const pair: Indicator[] = [];
			if (previous && from) pair.push({ id, target: previous, box: from, leaving: true });
			if (next && box) pair.push({ id: ++id, target: next, box });
			setIndicators(pair);
		};
		const reset = () => setIndicators(items => items.length ? [] : items);
		const scroll = ({ target }: Event) => {
			if (current?.host === document.body && target instanceof Node && target.contains(current.element)) reset();
		};
		const controller = new AbortController();
		const { signal } = controller;
		document.addEventListener("focusin", update, { capture: true, signal });
		document.addEventListener("focusout", update, { capture: true, signal });
		document.addEventListener("scroll", scroll, { capture: true, signal });
		window.addEventListener("resize", reset, { signal });
		return () => controller.abort();
	}, []);

	// 只在动画覆盖的控件上隐藏静态焦点样式，切换目标或动画结束时恢复。
	const covered = indicators.find(item => !item.leaving)?.target.element;
	useLayoutEffect(() => {
		if (!covered) return;
		covered.dataset.focusIndicator = "";
		return () => { delete covered.dataset.focusIndicator; };
	}, [covered]);

	return indicators.map(item => {
		const { id, target, box, from, leaving } = item;
		const offset = parseFloat(box.outlineOffset);
		return createPortal(<motion.span aria-hidden="true" className={target.fill ? "focus-fill" : "focus-ring"}
			initial={from ?? (leaving ? box : { ...box, outlineOffset: `${offset + 3}px`, opacity: 0 })}
			animate={leaving ? { ...box, outlineOffset: `${offset - 2}px`, opacity: 0 } : { ...box, opacity: 1 }}
			transition={leaving ? focusMotion.leave : from ? focusMotion.move : focusMotion.enter}
			onAnimationComplete={() => setIndicators(items => items.filter(other => other !== item))} />,
		target.host, String(id));
	});
}
