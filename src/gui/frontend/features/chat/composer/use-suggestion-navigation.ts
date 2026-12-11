import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type RefObject } from "react";

function focusSuggestion(event: KeyboardEvent, button: HTMLButtonElement | undefined) {
	if (!button) return;
	event.preventDefault();
	button.focus({ preventScroll: true });
	button.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function useSuggestionNavigation(editor: RefObject<HTMLTextAreaElement | null>) {
	const ref = useRef<HTMLUListElement>(null);
	const focused = useRef<HTMLButtonElement | null>(null);
	const [active, setActive] = useState<string | null>(null);
	useLayoutEffect(() => {
		const button = focused.current;
		if (button && (!button.isConnected || button.closest("[inert]"))) {
			focused.current = null;
			setActive(null);
			if (document.activeElement === document.body || document.activeElement === button) editor.current?.focus();
		}
	});
	const buttons = () => Array.from(ref.current?.querySelectorAll("button") ?? []).filter((button) => !button.closest("[inert]"));
	return {
		ref,
		active,
		enterSuggestions(event: KeyboardEvent<HTMLTextAreaElement>) {
			const items = buttons();
			focusSuggestion(event, event.key === "ArrowDown" ? items[0] : items.at(-1));
		},
		onFocus(event: FocusEvent<HTMLUListElement>) {
			if (event.target instanceof HTMLButtonElement) {
				focused.current = event.target;
				setActive(event.target.dataset.suggestion ?? null);
			}
		},
		onBlur(event: FocusEvent<HTMLUListElement>) {
			focused.current = null;
			if (!event.currentTarget.contains(event.relatedTarget)) setActive(null);
		},
		onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
			if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				editor.current?.focus();
				return;
			}
			if (event.key === "Tab") { editor.current?.focus(); return; }
			if (event.shiftKey || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
			const items = buttons();
			const index = items.findIndex((button) => button === event.target);
			if (index < 0) return;
			const step = event.key === "ArrowDown" ? 1 : -1;
			focusSuggestion(event, items[(index + step + items.length) % items.length]);
		},
	};
}
