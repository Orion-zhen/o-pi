import { useEffect, useReducer } from "react";

export function useSecondsUntil(at: number | null) {
	const [, tick] = useReducer(value => value + 1, 0);
	const seconds = at === null ? null : Math.max(0, Math.ceil((at - Date.now()) / 1000));
	const counting = seconds !== null && seconds > 0;
	useEffect(() => {
		if (!counting) return;
		const timer = setInterval(tick, 1000);
		return () => clearInterval(timer);
	}, [counting, at]);
	return seconds;
}
