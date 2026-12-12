import { memo } from "react";
import { AnimatePresence } from "motion/react";
import { Reveal } from "@/ui/motion/animated.tsx";
import { useDisclosureMemory } from "@/ui/disclosure-memory.ts";
import { Collapsible, CollapsibleContent } from "@/ui/collapsible.tsx";
import { Disclosure } from "@/ui/disclosure.tsx";
import { ActivityError, errorSummary } from "./tool-display.tsx";
import { ToolSummary } from "./tool-summary.tsx";
import { CodemodeActivity } from "./codemode-activity.tsx";
import { ToolBody } from "./tool-body.tsx";
import { ParameterValue } from "./tool-parameters.tsx";
import { sameToolActivity, type ToolActivity as Activity } from "../../../../../harness/runtime/presentation/transcript/activity.ts";
import { toolTarget } from "../../../../../harness/runtime/presentation/transcript/tool-target.ts";
import { SubagentProgress } from "./subagent-progress.tsx";
import { useToolOutput } from "./use-tool-output.ts";
import type { ToolResultView } from "../../../../../harness/runtime/presentation/messages/types.ts";
import { pretty } from "@/ui/content/format.ts";
import { SkillCard } from "../messages/skill-card.tsx";

export const ToolActivity = memo(function ToolActivity({ tool }: { tool: Activity }) {
	const output = tool.output?.preview;
	if (output?.view === "subagent" || tool.name === "subagent" && !output) return <>
		<SubagentProgress {...(output ? { details: output.details } : { state: tool.state, args: tool.args })} />
		<AnimatePresence initial={false}>{output && tool.output?.fullId && <Reveal>
			<Disclosure className="tool-raw" summary="完整卡片详情" lazy><FullCardDetails id={tool.output.fullId} preview={output} /></Disclosure>
		</Reveal>}</AnimatePresence>
	</>;
	return tool.name === "codemode" ? <CodemodeActivity tool={tool} /> : <StandardToolActivity tool={tool} />;
}, (before, after) => sameToolActivity(before.tool, after.tool));

function FullCardDetails({ id, preview }: { id: string; preview: ToolResultView }) {
	const result = useToolOutput(id, preview);
	return <AnimatePresence initial={false}>{result.state === "pending"
		? <Reveal key={result.error ? "error" : "loading"} role={result.error ? "alert" : "status"}>{result.error || "正在读取卡片详情…"}</Reveal>
		: <Reveal key="details"><pre>{pretty(result.value.details)}</pre></Reveal>}</AnimatePresence>;
}

function StandardToolActivity({ tool }: { tool: Activity }) {
	const [open, setOpen] = useDisclosureMemory(`tool:${tool.id}`, false);
	const output = tool.output?.preview;
	if (tool.name === "skill") return <SkillCard id={tool.id} name={output?.view === "skill" ? output.details.name : toolTarget(tool.name, tool.args)}
		loadedBy="agent" state={tool.state} preview={output} fullId={tool.output?.fullId} />;
	const active = tool.state === "running" || tool.state === "preparing";
	const error = tool.state === "failed" ? errorSummary(tool) : "";
	return (
		<section className="tool-activity">
			<Collapsible open={open} onOpenChange={setOpen}>
			<ToolSummary tool={tool} open={open} />
			<ActivityError>{error}</ActivityError>
			{tool.nestedCalls && <Disclosure className="tool-nested" summary={`${tool.nestedCalls.calls.length} 次嵌套调用`} lazy>
				{tool.nestedCalls.calls.map((call) => {
					const error = call.status === "error" ? errorSummary(call) : "";
					return <div key={call.id}>
						<strong>{call.name}</strong> · {call.status === "ok" ? "完成" : call.status === "error" ? "失败" : active ? "执行中" : "未完成"}
						{call.durationMs !== undefined && <span> · {call.durationMs} ms</span>}
						{call.arguments !== undefined && <ParameterValue value={call.arguments} />}
						{error && <p role="alert">{error}</p>}
					</div>;
				})}
				{!active && !tool.nestedCalls.complete && <p className="tool-note">嵌套记录不完整，部分参数、调用或完成状态未保留。</p>}
			</Disclosure>}
			<CollapsibleContent lazy><ToolBody tool={tool} /></CollapsibleContent>
			</Collapsible>
		</section>
	);
}
