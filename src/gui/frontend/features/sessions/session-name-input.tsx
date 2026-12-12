import { useCallback, useRef } from "react";

export function SessionNameInput({ name, finish }: { name: string; finish: (name: string, returnFocus: boolean) => void }) {
	const returnFocus = useRef(false);
	const bind = useCallback((input: HTMLInputElement | null) => {
		if (!input) return;
		const abort = new AbortController();
		const options = { capture: true, signal: abort.signal };
		document.addEventListener("pointerdown", (event) => {
			if (event.target !== input) input.blur();
		}, options);
		window.addEventListener("keydown", (event) => {
			const cancel = event.key === "Escape";
			if (event.isComposing || !cancel && (event.key !== "Enter" || event.target !== input)) return;
			event.preventDefault();
			event.stopPropagation();
			if (cancel) input.value = name;
			returnFocus.current = true;
			input.blur();
		}, options);
		return () => abort.abort();
	}, [name]);
	return <input ref={bind} className="session-name" aria-label="会话名称" defaultValue={name}
		maxLength={4096} autoFocus onFocus={(event) => event.currentTarget.select()}
		onBlur={(event) => finish(event.currentTarget.value.trim() || name, returnFocus.current)} />;
}
