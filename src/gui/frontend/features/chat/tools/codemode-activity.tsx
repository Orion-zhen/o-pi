import { isRecord } from "../../../../../harness/platform/record.ts";
import { ChevronRight, CodeXml } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { Reveal } from "@/ui/motion/animated.tsx";
import type { NestedCallView, ToolOutputView, ToolState } from "../../../../../harness/runtime/presentation/messages/types.ts";
import { ActivityError, ActivityState, errorSummary } from "./tool-display.tsx";
import { useDisclosureMemory } from "@/ui/disclosure-memory.ts";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/ui/collapsible.tsx";
import { Disclosure } from "@/ui/disclosure.tsx";
import { CodeBlock } from "@/ui/content/code-block.tsx";
import { ParameterValue } from "./tool-parameters.tsx";
import { RawToolContent } from "./tool-results.tsx";
import { ToolBody } from "./tool-body.tsx";
import { ToolSummary } from "./tool-summary.tsx";
import { useToolOutput } from "./use-tool-output.ts";
import type { ToolActivity } from "../../../../../harness/runtime/presentation/transcript/activity.ts";

export function CodemodeActivity({ tool }: { tool: ToolActivity }) {
	const [expanded, setExpanded] = useDisclosureMemory(`tool:${tool.id}`, null);
	const active = tool.state === "running" || tool.state === "preparing" || tool.state === "pending";
	const open = expanded ?? (active || tool.state === "failed");
	const calls = tool.nestedCalls?.calls ?? [];
	const failures = calls.filter((call) => call.status === "error").length;
	const error = tool.state === "failed" ? errorSummary(tool) : "";
	return <section className="tool-activity codemode-activity">
		<Collapsible open={open} onOpenChange={setExpanded}>
			<CollapsibleTrigger className="activity-summary">
				<CodeXml className="activity-icon" aria-hidden="true" /><span className="activity-label">codemode</span>
				<span className="activity-tail">
					<ActivityState state={tool.state} label={tool.state === "completed" ? "脚本完成" : undefined} durationMs={tool.durationMs}
						facts={<>{tool.nestedCalls ? `${calls.length} 次调用` : "执行脚本"}{failures > 0 && <span className="nested-failures"> · {failures} 次失败</span>}</>} />
					<ChevronRight className={`activity-chevron${open ? " expanded" : ""}`} aria-hidden="true" />
				</span>
			</CollapsibleTrigger>
			<ActivityError>{error}</ActivityError>
			<CollapsibleContent lazy>
				<div className="activity-body codemode-body">
					<div className="codemode-calls"><AnimatePresence initial={false}>
						{calls.map((call) => <Reveal key={call.id}><NestedCallRow call={call} active={active} stopped={tool.state === "stopped"} /></Reveal>)}
					</AnimatePresence></div>
					{!active && tool.nestedCalls?.complete === false && <p className="tool-note">调用记录不完整，部分参数、调用或完成状态未保留。</p>}
					{isRecord(tool.args) && typeof tool.args.code === "string" && <Disclosure className="tool-parameters" summary="脚本" lazy>
						<CodeBlock label="JavaScript" language="javascript" text={tool.args.code} />
					</Disclosure>}
					{!active && tool.output && <Disclosure className="tool-parameters codemode-output" summary="输出给模型" lazy>
						<CodemodeOutput output={tool.output} />
					</Disclosure>}
				</div>
			</CollapsibleContent>
		</Collapsible>
	</section>;
}

function NestedCallRow({ call, active, stopped }: { call: NestedCallView; active: boolean; stopped: boolean }) {
	const [expanded, setExpanded] = useDisclosureMemory(`nested:${call.id}`, null);
	const state: ToolState = call.status === "ok" ? "completed" : call.status === "error" ? "failed"
		: active ? "running" : stopped ? "stopped" : "unavailable";
	const tool: ToolActivity = { id: call.id, name: call.name, args: call.arguments, state, output: call.output, durationMs: call.durationMs };
	const open = expanded ?? state === "failed";
	const error = call.status === "error" ? errorSummary(call) : "";
	return <Collapsible className="tool-activity nested-tool-call" open={open} onOpenChange={setExpanded}>
		<ToolSummary tool={tool} open={open} stateLabel={state === "unavailable" ? "未完成" : undefined} />
		<ActivityError>{error}</ActivityError>
		<CollapsibleContent lazy><div className="nested-call-details">
			{call.output ? <ToolBody tool={tool} /> : <div className="activity-body">
				{call.arguments !== undefined ? <Disclosure className="tool-parameters" summary="参数" lazy>
					<ParameterValue value={call.arguments} />
				</Disclosure> : <p className="tool-note">参数未保留{call.argumentsBytes !== undefined && `（${call.argumentsBytes} 字节）`}</p>}
				{state === "completed" && (call.name === "write" || call.name === "edit")
					&& <p className="tool-note">历史记录未保存变更结果。</p>}
			</div>}
		</div></CollapsibleContent>
	</Collapsible>;
}

function CodemodeOutput({ output }: { output: ToolOutputView }) {
	const loaded = useToolOutput(output.fullId, output.preview);
	if (loaded.state === "pending") return <p className="tool-note" role={loaded.error ? "alert" : "status"}>{loaded.error || "正在读取工具结果…"}</p>;
	return <RawToolContent value={loaded.value.content} />;
}
