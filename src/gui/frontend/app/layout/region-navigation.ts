import type { KeyboardEvent } from "react";

function regionEntry(region: HTMLElement) {
	for (const selector of ["[data-focus-entry]:not(:disabled)", "[data-focus-fallback] button:enabled"]) {
		for (const item of region.querySelectorAll<HTMLElement>(selector)) {
			if (item.closest("[data-focus-region]") !== region || item.closest("[inert]")) continue;
			if (item.checkVisibility({ visibilityProperty: true })) return item;
		}
	}
}

export function navigateRegion(event: KeyboardEvent<HTMLDivElement>) {
	if (event.key !== "F6" || !window.opi || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return;
	const { currentTarget: app, target } = event;
	if (!(target instanceof HTMLElement) || !app.contains(target) || app.closest('[aria-hidden="true"]')) return;
	const regions = Array.from(app.querySelectorAll<HTMLElement>("[data-focus-region]"));
	if (event.shiftKey) regions.reverse();
	const current = target.closest("[data-focus-region]");
	const start = regions.findIndex(region => region === current) + 1;
	for (const region of [...regions.slice(start), ...regions.slice(0, start)]) {
		const entry = regionEntry(region);
		if (!entry) continue;
		event.preventDefault();
		entry.focus();
		return;
	}
}
