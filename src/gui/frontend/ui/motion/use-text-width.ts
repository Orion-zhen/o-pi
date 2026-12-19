import { useCallback, useState } from "react";
import { resize } from "motion";

export function useTextWidth() {
	const [width, setWidth] = useState<number>();
	const text = useCallback((element: HTMLSpanElement | null) => {
		if (element) return resize(element, (_, size) => setWidth(size.width));
	}, []);
	return { text, width };
}
