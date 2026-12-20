import type { MouseEventHandler } from "react";

export function hasTextSelection() {
	return Boolean(window.getSelection()?.toString());
}

export function copyMenu(value: string | (() => string)): MouseEventHandler<HTMLElement> {
	return (event) => {
		const desktop = window.opi;
		if (!desktop) return;
		const { target, currentTarget } = event;
		if (!(target instanceof Element) || !currentTarget.contains(target) || hasTextSelection()) return;
		const native = target.closest("img, canvas, a[href], input, textarea, [contenteditable]");
		if (native && native !== currentTarget) return;

		// 空代码块也归自己处理，不回退到外层消息。
		event.stopPropagation();
		const text = typeof value === "string" ? value : value();
		if (!text) return;
		event.preventDefault();
		desktop.copyMenu(text);
	};
}
