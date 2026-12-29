import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useVirtualRows } from "./use-virtual-rows.ts";

const focusable = () => true;

export function useNavigableRows<T extends object>(items: readonly T[], keyOf: (item: T) => string, estimate: number,
	threshold = 100, canFocus: (item: T) => boolean = focusable) {
	const [lastKey, setLastKey] = useState<string>();
	const remembered = items.findIndex(item => keyOf(item) === lastKey && canFocus(item));
	const tabStop = remembered < 0 ? items.findIndex(canFocus) : remembered;
	const list = useVirtualRows(items, keyOf, estimate, threshold, tabStop);
	const pending = useRef<string | undefined>(undefined);
	const { root, virtualizer } = list;
	const buttonAt = useCallback((index: number) => root.current?.querySelector<HTMLButtonElement>(`[data-index="${index}"]:not([inert]) [data-list-entry]`), [root]);
	useLayoutEffect(() => {
		if (pending.current === undefined) return;
		if (pending.current !== lastKey || remembered < 0) { pending.current = undefined; return; }
		const button = buttonAt(remembered);
		if (button) { pending.current = undefined; button.focus(); }
	});
	const focus = useCallback((index: number) => {
		const item = items[index];
		if (!item) return;
		const button = buttonAt(index);
		if (button) { button.focus(); return; }
		pending.current = keyOf(item);
		setLastKey(pending.current);
		virtualizer.scrollToIndex(index, { align: "auto" });
	}, [buttonAt, items, keyOf, virtualizer]);
	const entryProps = useCallback((index: number) => ({
		"data-list-entry": "", tabIndex: index === tabStop ? 0 : -1,
		onFocus: () => { const item = items[index]; if (item) setLastKey(keyOf(item)); },
		onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
			if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
			const { key } = event;
			if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
			event.preventDefault();
			const step = key === "ArrowDown" || key === "Home" ? 1 : -1;
			const start = key === "Home" ? 0 : key === "End" ? items.length - 1 : index + step;
			for (let next = start; next >= 0 && next < items.length; next += step) {
				const item = items[next];
				if (item && canFocus(item)) { focus(next); break; }
			}
		},
	}), [items, keyOf, tabStop, canFocus, focus]);
	return { ...list, entryProps, focus };
}
