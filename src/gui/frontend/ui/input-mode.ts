export function isTouchInput(): boolean {
	return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

export function modifierKey(): "⌘" | "Ctrl" {
	return /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "⌘" : "Ctrl";
}
