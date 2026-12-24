import { ChevronRight } from "lucide-react";
import { Hint } from "@/ui/floating/tooltip.tsx";
import { CollapsibleTrigger } from "@/ui/layout/collapsible.tsx";
import { ActivityState, toolDisplay } from "./tool-display.tsx";
import { toolTarget } from "../../../../../client/chat/tool-target.ts";
import type { ToolActivity } from "../../../../../client/chat/tool-activity.ts";

function toolFacts(tool: ToolActivity): string {
	const args = tool.args;
	if (tool.name === "read" && typeof args === "object" && args !== null) {
		if ("lines" in args && typeof args.lines === "string") return `行 ${args.lines}`;
		if ("pages" in args && typeof args.pages === "string") return `页 ${args.pages}`;
	}
	return tool.output?.preview.facts ?? "";
}

export function ToolSummary({ tool, open, stateLabel }: { tool: ToolActivity; open: boolean; stateLabel?: string | undefined }) {
	const { label, icon: Icon } = toolDisplay(tool.name);
	const target = toolTarget(tool.name, tool.args);
	const facts = toolFacts(tool);
	return <Hint content={tool.name}><CollapsibleTrigger className="activity-summary">
		<Icon className="activity-icon" aria-hidden="true" />
		<span className="activity-label">{label}</span>
		<code className="activity-target">{target}</code>
		<span className="activity-tail">
			<ActivityState state={tool.state} label={stateLabel} facts={facts} durationMs={tool.durationMs} />
			<ChevronRight className={`activity-chevron${open ? " expanded" : ""}`} aria-hidden="true" />
		</span>
	</CollapsibleTrigger></Hint>;
}
