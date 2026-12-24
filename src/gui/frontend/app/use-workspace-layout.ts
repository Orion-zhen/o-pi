import { useCallback, useState } from "react";
import { resize } from "motion";

type Columns = "single" | "split" | "wide";

export function useWorkspaceLayout() {
	const [columns, setColumns] = useState<Columns>();
	const [collapsed, setCollapsed] = useState(false);
	const [drawer, setDrawer] = useState(false);
	const toggle = useCallback(() => setCollapsed(value => !value), []);
	const close = useCallback(() => setDrawer(false), []);
	const measure = useCallback((app: HTMLDivElement | null) => {
		if (!app) return;
		const update = () => {
			const mode = getComputedStyle(app).getPropertyValue("--columns").trim();
			setColumns(mode === "single" || mode === "split" ? mode : "wide");
			if (mode !== "single") setDrawer(false);
		};
		update();
		const stop = resize(app, update);
		// 字号变化也会跨过容器断点，此时窗口尺寸不变。
		const toolbar = app.querySelector<HTMLElement>(".topbar");
		const stopToolbar = toolbar && resize(toolbar, update);
		return () => { stop(); stopToolbar?.(); };
	}, []);
	return { columns, collapsed, drawer, setDrawer, toggle, close, measure };
}
