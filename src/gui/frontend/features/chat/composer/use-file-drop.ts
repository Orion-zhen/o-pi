import { useEffect, useRef, useState } from "react";

export function useFileDrop() {
	const ref = useRef<HTMLDivElement>(null);
	const [state, setState] = useState<"idle" | "ready" | "over">("idle");

	useEffect(() => {
		const controller = new AbortController();
		const options = { signal: controller.signal };
		let depth = 0;
		const reset = () => { depth = 0; setState("idle"); };
		const track = (event: DragEvent) => {
			if (!event.dataTransfer?.types.includes("Files")) return;
			event.preventDefault();
			if (event.type === "dragenter") depth++;
			const over = event.target instanceof Node && ref.current?.contains(event.target);
			event.dataTransfer.dropEffect = over ? "copy" : "none";
			setState(over ? "over" : "ready");
		};
		document.addEventListener("dragenter", track, options);
		document.addEventListener("dragover", track, options);
		document.addEventListener("dragleave", () => {
			if (!depth) return;
			depth--;
			if (!depth) reset();
		}, options);
		document.addEventListener("drop", event => {
			// 阻止文件在输入框外松开时触发浏览器导航。
			if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
			reset();
		}, options);
		document.addEventListener("dragend", reset, options);
		window.addEventListener("blur", reset, options);
		return () => controller.abort();
	}, []);

	return { ref, state };
}
