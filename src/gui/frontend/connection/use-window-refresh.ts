import { useEffect, useEffectEvent } from "react";

/** 合并窗口焦点和页面可见性事件，不在后台轮询。 */
export function useWindowRefresh(connected: boolean, refresh: () => void) {
	useEffect(() => { if (connected) void refresh(); }, [connected, refresh]);
	const onRefresh = useEffectEvent(refresh);
	useEffect(() => {
		if (!connected) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const onFocus = () => {
			if (document.visibilityState !== "visible") return;
			clearTimeout(timer);
			timer = setTimeout(() => onRefresh(), 150);
		};
		const unsubscribe = window.opi?.onCommand((command) => { if (command === "resume") onFocus(); });
		window.addEventListener("focus", onFocus);
		document.addEventListener("visibilitychange", onFocus);
		return () => {
			clearTimeout(timer);
			unsubscribe?.();
			window.removeEventListener("focus", onFocus);
			document.removeEventListener("visibilitychange", onFocus);
		};
	}, [connected]);
}
