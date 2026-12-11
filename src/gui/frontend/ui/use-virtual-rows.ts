import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";

/** 小列表保留自然布局，大列表只挂载视口附近的行。 */
export function useVirtualRows<T extends object>(items: readonly T[], keyOf: (item: T) => string, estimateSize: number, threshold = 100, tabStop = -1) {
	const root = useRef<HTMLElement>(null);
	const count = items.length;
	const itemAt = useCallback((index: number) => items[index] as T, [items]);
	const getKey = useCallback((index: number) => keyOf(itemAt(index)), [itemAt, keyOf]);
	const [scrollMargin, setScrollMargin] = useState(0);
	const windowed = count > threshold;
	const [focused, setFocused] = useState<{ key: string; index: number }>();
	const [selection, setSelection] = useState<readonly [number, number]>();
	let focusedIndex = -1;
	if (focused) {
		if (focused.index < count && getKey(focused.index) === focused.key) focusedIndex = focused.index;
		else focusedIndex = items.findIndex(item => keyOf(item) === focused.key);
	}
	const rangeExtractor = useCallback((range: Parameters<typeof defaultRangeExtractor>[0]) => {
		const indexes = new Set(defaultRangeExtractor(range));
		if (focusedIndex >= 0) indexes.add(focusedIndex);
		if (tabStop >= 0) indexes.add(tabStop);
		if (selection) for (let index = selection[0]; index <= Math.min(selection[1], count - 1); index++) indexes.add(index);
		return [...indexes].sort((a, b) => a - b);
	}, [focusedIndex, selection, count, tabStop]);
	const virtualizer = useVirtualizer<HTMLElement, HTMLElement>({
		count, getItemKey: getKey, estimateSize: () => estimateSize,
		getScrollElement: () => root.current?.closest<HTMLElement>("[data-list-scroll]") ?? null,
		overscan: 8, scrollMargin, enabled: windowed, rangeExtractor,
		directDomUpdates: true, directDomUpdatesMode: "position",
	});
	const containerRef = useCallback((element: HTMLElement | null) => {
		root.current = element;
		virtualizer.containerRef(windowed ? element : null);
		return () => {
			root.current = null;
			virtualizer.containerRef(null);
			// 自然布局恢复自动高度，行的 top 在静态定位下不生效，仍由虚拟器持有。
			if (windowed) element?.style.removeProperty("height");
		};
	}, [virtualizer, windowed]);
	useLayoutEffect(() => {
		const element = root.current;
		const scroll = element?.closest<HTMLElement>("[data-list-scroll]");
		if (!windowed || !element || !scroll) return;
		const measure = () => setScrollMargin(element.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(scroll);
		if (element.parentElement) observer.observe(element.parentElement);
		if (scroll.firstElementChild) observer.observe(scroll.firstElementChild);
		return () => observer.disconnect();
	}, [windowed, count]);
	useLayoutEffect(() => {
		const element = root.current;
		if (!windowed || !element) return;
		const focus = (event: FocusEvent) => {
			if (!(event.target instanceof HTMLElement)) return;
			const row = event.target.closest<HTMLElement>("[data-index]");
			if (row) {
				const index = Number(row.dataset.index);
				const item = items[index];
				if (item) setFocused({ key: keyOf(item), index });
			}
		};
		const blur = (event: FocusEvent) => {
			if (!(event.relatedTarget instanceof Node) || !element.contains(event.relatedTarget)) setFocused(undefined);
		};
		const select = () => {
			const selected = document.getSelection();
			const indexOf = (node: Node | null) => {
				const item = node instanceof Element ? node : node?.parentElement;
				const row = item?.closest<HTMLElement>("[data-index]");
				return row && element.contains(row) ? Number(row.dataset.index) : undefined;
			};
			const first = indexOf(selected?.anchorNode ?? null);
			const last = indexOf(selected?.focusNode ?? null);
			if (!selected?.isCollapsed && first !== undefined && last !== undefined) {
				const start = Math.min(first, last), end = Math.max(first, last);
				setSelection((before) => before?.[0] === start && before[1] === end ? before : [start, end]);
			} else setSelection(undefined);
		};
		document.addEventListener("selectionchange", select);
		element.addEventListener("focusin", focus);
		element.addEventListener("focusout", blur);
		return () => {
			document.removeEventListener("selectionchange", select);
			element.removeEventListener("focusin", focus); element.removeEventListener("focusout", blur);
		};
	}, [windowed, items, keyOf]);
	const rows = windowed
		? virtualizer.getVirtualItems().map(({ index, key }) => ({ item: itemAt(index), index, key: String(key) }))
		: items.map((item, index) => ({ item, index, key: keyOf(item) }));
	const style: CSSProperties | undefined = windowed ? { position: "relative", display: "block" } : undefined;
	const rowStyle = windowed ? { position: "absolute" as const, left: 0, width: "100%" } : undefined;
	return { root, containerRef, rows, style, rowStyle, windowed, virtualizer };
}
