import { useRef, type KeyboardEvent } from "react";

export function usePickerNavigation(close: () => void) {
	const trigger = useRef<HTMLButtonElement>(null);
	const search = useRef<HTMLInputElement>(null);
	const list = useRef<HTMLDivElement>(null);
	return {
		trigger, search, list,
		onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
			if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
			if (event.key === "Tab") {
				const stops = event.currentTarget.querySelectorAll('input, button:not([tabindex="-1"])');
				const exits = event.shiftKey ? event.target === stops[0]
					: event.target === stops[stops.length - 1] || list.current?.contains(document.activeElement);
				if (exits) { trigger.current?.focus(); close(); }
				return;
			}
			if (event.shiftKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
			const options = Array.from(list.current?.querySelectorAll("button") ?? []).filter((button) => !button.closest("[inert]"));
			const index = options.findIndex((button) => button === event.target);
			const down = event.key === "ArrowDown";
			let next: HTMLElement | null | undefined;
			if (event.target === search.current) next = down ? options[0] : options.at(-1);
			else if (index >= 0) next = down ? options[Math.min(index + 1, options.length - 1)] : options[index - 1] ?? search.current;
			if (next) { event.preventDefault(); next.focus(); }
		},
	};
}
