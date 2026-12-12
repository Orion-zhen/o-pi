import { isRecord } from "../../../../../harness/platform/record.ts";
import { Bot, ChevronRight } from "lucide-react";
import { createContext, useContext, useId, type MouseEvent } from "react";
import { AnimatePresence } from "motion/react";
import { Crossfade, InlineFade, Reveal } from "@/ui/motion/animated.tsx";
import { reveal } from "@/ui/motion/transitions.ts";
import { ActivityIcon, toolStates } from "./tool-display.tsx";
import type { SubagentDetails } from "../../../../../harness/runtime/presentation/messages/tool-details.ts";
import { clean } from "@/ui/content/format.ts";
import type { ToolState } from "../../../../../harness/runtime/presentation/messages/types.ts";

export const OpenSubagent = createContext<((runId: string, agent: string, trigger: HTMLButtonElement) => void) | null>(null);

export function SubagentModel({ model, thinkingLevel, id }: { model: string | undefined; thinkingLevel: string | undefined; id?: string }) {
	const label = thinkingLevel && model ? `${model}:${thinkingLevel}` : model;
	return <AnimatePresence initial={false}>{label && <InlineFade className="subagent-model" id={id} title={label}>
		<Crossfade value={label} />
	</InlineFade>}</AnimatePresence>;
}

type Draft = { args: unknown; state: ToolState };

function draftCard({ args, state }: Draft): Omit<SubagentDetails, "status"> & { status: ToolState } {
	const input = isRecord(args) ? args : {};
	const name = typeof input.profile === "string" ? clean(input.profile) : "";
	return { agent: name || "子代理", task: typeof input.task === "string" ? input.task : "", status: state, warnings: [] };
}

export function SubagentProgress(props: { details: SubagentDetails } | Draft) {
	const open = useContext(OpenSubagent);
	const id = useId();
	const details = "details" in props ? props.details : draftCard(props);
	const { task, status } = details;
	const agent = clean(details.agent);
	const label = status === "pending" ? "排队中" : status === "preparing" ? "准备中" : toolStates[status];
	const runId = details.runId;
	const onClick = runId && open ? (e: MouseEvent<HTMLButtonElement>) => open(runId, agent, e.currentTarget) : undefined;
	return <div className="subagent-progress"><button type="button" className="subagent-task" disabled={!onClick} onClick={onClick}
		aria-label={onClick ? `打开 ${agent} 子会话` : agent} aria-describedby={`${details.model ? `${id}-model ` : ""}${id}-state ${id}`}>
		<span className="subagent-task-heading"><span className="subagent-identity">
			<span className="subagent-name"><span className="subagent-avatar"><Bot aria-hidden="true" /></span><strong>{agent}</strong></span>
			<SubagentModel id={`${id}-model`} model={details.model} thinkingLevel={details.thinkingLevel} /></span>
			<span id={`${id}-state`} className="subagent-task-state"><ActivityIcon state={status} /><Crossfade value={status}>{label}</Crossfade></span>
			<AnimatePresence initial={false}>{onClick && <InlineFade className="subagent-nav"><ChevronRight aria-hidden="true" /></InlineFade>}</AnimatePresence></span>
		<span id={id} className="subagent-task-description">{clean(task)}</span>
		<AnimatePresence initial={false}>
			{details.output && <InlineFade key="output" {...reveal} className="subagent-line"><span className="subagent-current">{clean(details.output)}</span></InlineFade>}
			{details.error && <InlineFade key="error" {...reveal} className="subagent-line" role="alert"><span className="subagent-error">{clean(details.error)}</span></InlineFade>}
		</AnimatePresence>
	</button><AnimatePresence initial={false}>{details.warnings.map(warning => <Reveal key={warning}><p className="subagent-warning">{clean(warning)}</p></Reveal>)}</AnimatePresence></div>;
}
