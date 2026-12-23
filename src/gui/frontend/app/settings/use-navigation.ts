import { useCallback, useState } from "react";
import { resize } from "motion";
import type { SettingsCategory } from "./navigation.ts";

type Mode = "wide" | "index" | "detail";
type Navigation = { mode?: Mode; category: SettingsCategory; visited: Set<SettingsCategory> };

function navigate(current: Navigation, mode: Mode, category = current.category): Navigation {
	if (current.mode === mode && current.category === category) return current;
	const visited = mode === "index" ? current.visited : new Set(current.visited).add(category);
	return { mode, category, visited };
}

export function useSettingsNavigation() {
	const [state, setState] = useState<Navigation>({ category: "appearance", visited: new Set() });
	const measure = useCallback((shell: HTMLDivElement | null) => {
		if (!shell) return;
		const update = () => {
			const compact = getComputedStyle(shell).getPropertyValue("--panel-compact").trim() === "1";
			setState(current => {
				if (!compact) return navigate(current, "wide");
				return navigate(current, current.mode === "wide" ? "detail" : current.mode ?? "index");
			});
		};
		update();
		return resize(shell, update);
	}, []);
	const select = (id: SettingsCategory) => setState(current => navigate(current, current.mode === "wide" ? "wide" : "detail", id));
	const back = state.mode === "detail" ? { label: "返回设置分类", onClick: () => setState(current => navigate(current, "index")) } : undefined;
	return { ...state, measure, select, back };
}
