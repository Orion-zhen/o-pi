import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from "react";

import type { SessionViewState } from "@/features/sessions/session-views.ts";

export function useTranscriptScroll(sessionId: string | undefined, view: SessionViewState | undefined) {
	const scroll = useRef<HTMLDivElement>(null);
	const content = useRef<HTMLDivElement>(null);
	const [highlight, setHighlight] = useState<{ key: number; bounds: Pick<DOMRect, "left" | "top" | "width" | "height"> } | null>(null);
	const landing = useRef<{ target: HTMLElement; top: number } | null>(null);
	const mode = useRef<"follow" | "paused" | "returning">("follow");
	const locationVersion = useRef(0);
	const restoring = useRef<number | undefined>(undefined);
	const lastScrollTop = useRef(0);
	const [showLatest, setShowLatest] = useState(false);
	const atWelcome = () => Boolean(content.current?.querySelector(".welcome"));
	const atEnd = (threshold = 60) => atWelcome() || Boolean(scroll.current &&
		scroll.current.scrollHeight - scroll.current.clientHeight - scroll.current.scrollTop <= threshold);
	const jumpTo = (top: number) => {
		scroll.current?.scrollTo({ top, behavior: "instant" });
		lastScrollTop.current = scroll.current?.scrollTop ?? 0;
	};
	// 欢迎页从顶部展示，消息流继续跟随底部。
	const pinToBottom = () => { if (scroll.current) jumpTo(atWelcome() ? 0 : scroll.current.scrollHeight); };
	const cancelLocation = () => { locationVersion.current++; landing.current = null; setHighlight(null); };
	const finishLocation = () => {
		const viewport = scroll.current;
		const destination = landing.current;
		const body = content.current;
		if (!viewport || !body || !destination || Math.abs(viewport.scrollTop - destination.top) > 1) return;
		landing.current = null;
		if (!body.contains(destination.target)) return;
		const targetBounds = destination.target.getBoundingClientRect();
		const bodyBounds = body.getBoundingClientRect();
		setHighlight({ key: locationVersion.current, bounds: {
			left: targetBounds.left - bodyBounds.left, top: targetBounds.top - bodyBounds.top,
			width: targetBounds.width, height: targetBounds.height,
		} });
	};
	const centerTarget = (target: HTMLElement, version: number) => {
		const viewport = scroll.current;
		if (version !== locationVersion.current || !viewport?.contains(target)) return;
		const bounds = target.getBoundingClientRect();
		const top = viewport.scrollTop + bounds.top - viewport.getBoundingClientRect().top
			- (viewport.clientHeight - Math.min(bounds.height, viewport.clientHeight)) / 2;
		const destination = Math.max(0, Math.min(top, viewport.scrollHeight - viewport.clientHeight));
		landing.current = { target, top: destination };
		viewport.scrollTo({ top: destination, behavior: "smooth" });
		finishLocation();
		target.closest<HTMLElement>(".transcript-row")?.focus({ preventScroll: true });
	};
	const followLatest = () => {
		cancelLocation();
		mode.current = "follow";
		restoring.current = undefined;
		setShowLatest(false);
		pinToBottom();
	};
	const toLatest = () => {
		const viewport = scroll.current;
		if (!viewport || atEnd(1)) return followLatest();
		cancelLocation();
		mode.current = "returning";
		viewport.scrollTo({ top: viewport.scrollHeight, behavior: "smooth" });
	};
	const interrupt = () => {
		cancelLocation();
		if (mode.current !== "returning") return;
		mode.current = "paused";
		const viewport = scroll.current;
		viewport?.scrollTo({ top: viewport.scrollTop, behavior: "instant" });
	};
	useLayoutEffect(() => {
		const viewport = scroll.current;
		const body = content.current;
		if (!viewport || !body) return;
		const saved = view?.position;
		const paused = saved?.follow === false;
		mode.current = paused ? "paused" : "follow";
		restoring.current = paused ? saved.top : undefined;
		const restore = () => {
			if (restoring.current !== undefined) jumpTo(restoring.current);
			else if (mode.current === "follow") pinToBottom();
		};
		restore();
		lastScrollTop.current = saved?.top ?? viewport.scrollTop;
		setShowLatest(paused);
		const observer = new ResizeObserver(() => {
			setHighlight(null);
			if (mode.current === "returning") return;
			restore();
			setShowLatest(mode.current !== "follow" && !atEnd());
		});
		const finishReturn = () => {
			finishLocation();
			if (mode.current !== "returning") return;
			if (atEnd(1)) {
				mode.current = "follow";
				setShowLatest(false);
			} else viewport.scrollTo({ top: viewport.scrollHeight, behavior: "smooth" });
		};
		observer.observe(body);
		observer.observe(viewport);
		viewport.addEventListener("scrollend", finishReturn);
		return () => {
			if (sessionId && view) view.position = { top: lastScrollTop.current, follow: mode.current === "follow" };
			cancelLocation();
			observer.disconnect();
			viewport.removeEventListener("scrollend", finishReturn);
		};
	}, [sessionId, view]);
	return {
		scroll, content, highlight, showLatest, toLatest, followLatest,
		restorePosition: () => {
			if (restoring.current !== undefined && scroll.current) {
				jumpTo(restoring.current);
				restoring.current = undefined;
			}
		},
		atLatest: () => restoring.current === undefined && atEnd(),
		onWheel: (event: WheelEvent<HTMLDivElement>) => {
			interrupt();
			if (event.deltaY < 0) {
				mode.current = "paused";
				if (scroll.current) lastScrollTop.current = scroll.current.scrollTop;
			}
		},
		onTouchStart: interrupt,
		onPointerDown: interrupt,
		onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
			if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) interrupt();
		},
		toEntry: (id: string) => {
			const selector = CSS.escape(id);
			const entry = `[data-entry-id="${selector}"]`;
			const group = `[data-entry-ids~="${selector}"]`;
			const target = content.current?.querySelector<HTMLElement>(`.reply-answer ${entry}`) ??
				content.current?.querySelector<HTMLElement>(`.reply-body ${entry}`) ??
				content.current?.querySelector<HTMLElement>(entry) ??
				// 尚未挂载的工具先定位到折叠容器，展开后再取具体条目。
				content.current?.querySelector<HTMLElement>(`.reply-activity${group} .collapse-content`) ??
				content.current?.querySelector<HTMLElement>(group);
			if (!target) return;
			interrupt();
			mode.current = "paused";
			const expanding: Element[] = [];
			let ancestor = target.parentElement;
			while (ancestor && ancestor !== content.current) {
				if (ancestor.matches('[data-slot="collapsible"][data-state="closed"]')) {
					const trigger = ancestor.querySelector<HTMLButtonElement>(':scope > [data-slot="collapsible-trigger"]');
					const controls = trigger?.getAttribute("aria-controls");
					const body = ancestor.querySelector(':scope > [data-slot="collapsible-content"] > .collapse-content');
					if (trigger && (body?.contains(target) || controls?.split(/\s+/).some((id) => target.ownerDocument.getElementById(id)?.contains(target)))) trigger.click();
					if (body) expanding.push(body);
				}
				ancestor = ancestor.parentElement;
			}
			const version = locationVersion.current;
			requestAnimationFrame(() => {
				// 展开后的尺寸稳定再定位，反向操作取消的过渡也视为结束。
				const animations = expanding.flatMap((body) => body.getAnimations().map((animation) => animation.finished));
				void Promise.allSettled(animations).then(() => centerTarget(target.querySelector<HTMLElement>(entry) ?? target, version));
			});
		},
		onScroll: () => {
			const viewport = scroll.current;
			if (!viewport || mode.current === "returning" || restoring.current !== undefined) return;
			const delta = viewport.scrollTop - lastScrollTop.current;
			lastScrollTop.current = viewport.scrollTop;
			if (mode.current === "follow" && delta >= 0) return;
			const atBottom = atEnd();
			if (mode.current !== "paused" || delta > 0) mode.current = atBottom ? "follow" : "paused";
			setShowLatest(!atBottom);
		},
		onClickCapture: (event: MouseEvent<HTMLDivElement>) => {
			cancelLocation();
			// 用户展开过程详情时保留阅读位置，不随下一段输出跳到底部。
			if (event.target instanceof Element && event.target.closest('[data-slot="collapsible-trigger"]')) mode.current = "paused";
		},
	};
}
