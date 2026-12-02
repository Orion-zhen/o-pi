import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import type { TuiToolsSnapshot } from "../../types.ts";

const CAPABILITY_GROUPS = {
	files: ["ls", "read", "write", "edit", "find", "grep"],
	web: ["websearch", "webfetch"],
	shell: ["bash", "powershell"],
	skill: ["skill"],
	subagent: ["subagent"],
};

export function formatCapabilitySummary(tools: TuiToolsSnapshot, width: number, theme: Pick<Theme, "fg">): string | undefined {
	const parts: string[] = [];
	for (const [label, names] of Object.entries(CAPABILITY_GROUPS)) {
		const total = names.filter(name => tools.allNames.includes(name)).length;
		if (!total) continue;
		const active = names.filter(name => tools.activeNames.includes(name)).length;
		const count = total === 1 ? "" : active === total ? `:${total}` : `:${active}/${total}`;
		parts.push(theme.fg(active === 0 ? "dim" : active === total ? "success" : "warning", label + count));
	}
	return parts.length ? truncateToWidth(parts.join(" "), width, "…") : undefined;
}
