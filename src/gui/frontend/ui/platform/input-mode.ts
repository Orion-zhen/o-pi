import { useSyncExternalStore } from "react";

let touch: boolean | undefined;
const touchQuery = "(pointer: coarse) and (hover: none)";
const touchLayout = () => window.matchMedia(touchQuery).matches;

function subscribeLayout(change: () => void) {
	const media = window.matchMedia(touchQuery);
	media.addEventListener("change", change);
	return () => media.removeEventListener("change", change);
}

export function useTouchLayout() {
	return useSyncExternalStore(subscribeLayout, touchLayout, () => false);
}

export function trackInputMode() {
	window.addEventListener("pointerdown", event => { touch = event.pointerType === "touch"; }, true);
	window.addEventListener("keydown", event => {
		if (event.isTrusted && !event.isComposing && ["Tab", "Escape", "F6", "ArrowDown", "ArrowUp"].includes(event.key)) touch = false;
	}, true);
}

export function isTouchInput(): boolean {
	return touch ?? touchLayout();
}

export function modifierKey(): "⌘" | "Ctrl" {
	return /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "⌘" : "Ctrl";
}
