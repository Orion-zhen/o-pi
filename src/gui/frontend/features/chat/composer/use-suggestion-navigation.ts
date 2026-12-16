import { useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type RefObject } from "react";

function focusSuggestion(event: KeyboardEvent, button: HTMLButtonElement | undefined) {
	if (!button) return;
	event.preventDefault();
	button.focus({ preventScroll: true });
	button.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function useSuggestionNavigation(editor: RefObject<HTMLTextAreaElement | null>) {
	const ref = useRef<HTMLUListElement>(null);
	const [focused, setFocused] = useState<HTMLButtonElement | null>(null);
	useLayoutEffect(() => {
		if (focused && (!focused.isConnected || focused.closest("[inert]"))) {
			setFocused(null);
			if (document.activeElement === document.body || document.activeElement === focused) editor.current?.focus();
		}
	});
	const buttons = () => Array.from(ref.current?.querySelectorAll("button") ?? []).filter((button) => !button.closest("[inert]"));
	return {
		ref,
		active: focused?.dataset.suggestion,
		enterSuggestions(event: KeyboardEvent<HTMLTextAreaElement>) {
			focusSuggestion(event, buttons()[0]);
		},
		onFocus(event: FocusEvent<HTMLUListElement>) {
			if (event.target instanceof HTMLButtonElement) setFocused(event.target);
		},
		onBlur(event: FocusEvent<HTMLUListElement>) {
			if (!event.currentTarget.contains(event.relatedTarget)) setFocused(null);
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
