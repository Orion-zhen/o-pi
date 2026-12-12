import { ChevronRight } from "lucide-react";
import { toolFacts } from "../../../../../harness/runtime/presentation/messages/tool-facts.ts";
import { Hint } from "@/ui/tooltip.tsx";
import { CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { ActivityState, toolDisplay } from "./tool-display.tsx";
import { toolTarget } from "../../../../../harness/runtime/presentation/transcript/tool-target.ts";
import type { ToolActivity } from "../../../../../harness/runtime/presentation/transcript/activity.ts";

export function ToolSummary({ tool, open, stateLabel }: { tool: ToolActivity; open: boolean; stateLabel?: string | undefined }) {
	const { label, icon: Icon } = toolDisplay(tool.name);
	const target = toolTarget(tool.name, tool.args);
	const facts = toolFacts({ ...tool, output: tool.output?.preview });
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
