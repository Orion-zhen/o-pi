import { useState, type MouseEvent } from "react";

/** 确认状态只保留到失焦、点击外部或按 Esc。 */
export function useConfirmation() {
	const [armed, arm] = useState<string>();
	const cancel = () => arm(undefined);
	function listen(button: HTMLButtonElement | null) {
		if (!button) return;
		const controller = new AbortController();
		const options = { capture: true, signal: controller.signal };
		document.addEventListener("pointerdown", (event) => {
			if (event.target instanceof Node && !button.contains(event.target)) cancel();
		}, options);
		// 先于弹窗的 document 捕获监听处理 Esc，只撤销本次确认。
		window.addEventListener("keydown", (event) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			cancel();
		}, options);
		return () => controller.abort();
	}
	function props(id: string, confirm: () => void, allowShortcut = false) {
		return {
			ref: armed === id ? listen : undefined,
			onBlur: armed === id ? cancel : undefined,
			onClick(event: MouseEvent<HTMLButtonElement>) {
				if (armed !== id && !(allowShortcut && (event.ctrlKey || event.metaKey))) return arm(id);
				cancel();
				confirm();
			},
		};
	}
	return { armed, props };
}
