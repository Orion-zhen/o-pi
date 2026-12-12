import { memo } from "react";
import { rawToolOutput } from "../../../../../harness/runtime/presentation/messages/output.ts";
import { type ToolResultView } from "../../../../../harness/runtime/presentation/messages/types.ts";
import { Disclosure } from "@/ui/disclosure.tsx";
import { pretty } from "@/ui/content/format.ts";
import { useToolOutput } from "./use-tool-output.ts";
import { ParameterValue } from "./tool-parameters.tsx";
import { ToolResult } from "./tool-results.tsx";
import type { ToolActivity } from "../../../../../harness/runtime/presentation/transcript/activity.ts";

/** 普通调用和嵌套调用共用结果渲染及大载荷按需读取。 */
export function ToolBody({ tool }: { tool: ToolActivity }) {
	const loaded = useToolOutput(tool.output?.fullId, tool.output?.preview);
	if (loaded.state === "pending") return <p className="tool-note" role={loaded.error ? "alert" : "status"}>{loaded.error || "正在读取工具结果…"}</p>;
	const resolved = { ...tool, output: loaded.value };
	return <div className="activity-body">
		{tool.args !== undefined && <Disclosure className="tool-parameters" summary="参数" lazy><ParameterValue value={tool.args} /></Disclosure>}
		<ToolResult tool={resolved} />
		<Disclosure className="tool-raw" summary="原始数据" lazy><RawToolData args={tool.args} output={resolved.output} /></Disclosure>
	</div>;
}

const RawToolData = memo(function RawToolData({ args, output }: { args: unknown; output: ToolResultView | undefined }) {
	return <pre>{pretty({ arguments: args, result: output && rawToolOutput(output) })}</pre>;
});
