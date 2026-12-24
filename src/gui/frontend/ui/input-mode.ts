let touch: boolean | undefined;

export function trackInputMode() {
	window.addEventListener("pointerdown", event => { touch = event.pointerType === "touch"; }, true);
	window.addEventListener("keydown", event => {
		if (event.isTrusted && !event.isComposing && ["Tab", "Escape", "F6", "ArrowDown", "ArrowUp"].includes(event.key)) touch = false;
	}, true);
}

export function isTouchInput(): boolean {
	return touch ?? window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

export function modifierKey(): "⌘" | "Ctrl" {
	return /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "⌘" : "Ctrl";
}
