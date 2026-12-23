import { isRecord } from "../../harness/platform/record.ts";
import { stripAnsi } from "../../harness/platform/text/strip-ansi.ts";
import { compile } from "@earendil-works/pi-schema";
import type { SubagentCard } from "../../harness/tools/subagent/card.ts";
import { short } from "../../protocol/schema.ts";
import { skillView, toolDetails, type ToolDetails, type SubagentDetails } from "../../protocol/tool-details.ts";
import type { ToolResultView, ToolOutput } from "../../protocol/messages.ts";

const queryableId = compile(short).check;

/** 只投影可见字段。可打开子会话时附上查询 ID，不发送宿主路径。 */
function subagentSummary(run: SubagentCard): SubagentDetails {
	const { runId, agent, task, warnings, status } = run;
	const identity = { agent, task, warnings };
	if (status === "pending") return { ...identity, status };
	const activity = { ...identity, model: run.model, thinkingLevel: run.thinkingLevel,
		runId: run.sessionFile && queryableId(runId) ? runId : undefined };
	if (status === "running") return { ...activity, status };
	if (status === "paused") return { ...activity, status, ...(run.output && { output: run.output.slice(0, 320) }) };
	return { ...activity, output: run.output.slice(0, 320), error: run.error,
		status: run.error === "subagent aborted" ? "stopped" : run.error !== undefined ? "failed" : "completed" };
}

function classify(name: string, details: Record<string, unknown>, content: unknown): ToolDetails {
	switch (name) {
		case "skill": return skillView(content, details) ?? { view: "raw" };
		case "read": if (toolDetails.read(details)) return { view: "read", details }; break;
		case "edit": case "write": if (toolDetails.diff(details)) return { view: "diff", details }; break;
		case "grep": if (toolDetails.grep(details)) return { view: "grep", details }; break;
		case "find": if (toolDetails.find(details)) return { view: "find", details }; break;
		case "subagent": if (toolDetails.subagent(details)) return { view: "subagent", details: subagentSummary(details) }; break;
		case "websearch": if (toolDetails.websearch(details)) return { view: "websearch", details }; break;
		case "webfetch": if (toolDetails.webfetch(details)) return { view: "webfetch", details }; break;
	}
	return { view: (name === "websearch" || name === "webfetch") && details.status === "progress" ? "progress" : "raw" };
}

function facts(name: string, result: ToolDetails, details: Record<string, unknown>): string {
	switch (result.view) {
		case "websearch": return `${result.details.results.length} 个结果`;
		case "webfetch": return [result.details.http_status, result.details.format, result.details.completeness === "partial" ? "部分内容" : ""].filter(Boolean).join(" · ");
		case "progress": {
			const phases: Record<string, string> = { requesting: "请求中", redirecting: "重定向中", downloading: "下载中", converting: "提取正文", parsing: "整理结果" };
			return [typeof details.phase === "string" ? phases[details.phase] : "", typeof details.received_bytes === "number" ? `${(details.received_bytes / 1024).toFixed(1)} KB` : ""].filter(Boolean).join(" · ");
		}
	}
	if (name === "read") {
		if (typeof details.total_lines === "number") return `${details.total_lines} 行`;
		if (typeof details.total_pages === "number") return `${details.total_pages} 页`;
		if (details.media_type === "image") return "图片";
	}
	if (name === "grep" && typeof details.returned_regions === "number") return `${details.returned_regions} 处结果`;
	if (name === "find" && typeof details.returned_matches === "number") return `${details.returned_matches} 项`;
	if (result.view === "diff") {
		const lines = result.details.diff.split("\n");
		return `+${lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).length} -${lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).length}`;
	}
	if ((name === "bash" || name === "powershell") && typeof details.exit_code === "number") return `退出 ${details.exit_code}`;
	return "";
}

function errorSummary(error: unknown, content: unknown): string {
	if (isRecord(error) && typeof error.message === "string") return stripAnsi(error.message);
	if (!Array.isArray(content)) return "";
	for (const block of content) {
		if (isRecord(block) && block.type === "text" && typeof block.text === "string")
			return stripAnsi(block.text).split("\n").find(line => line.trim()) ?? "";
	}
	return "";
}

/** 扩展和历史记录只在投影边界解析。不能识别的结构保留原始数据，不进入富展示。 */
export function projectToolOutput(name: string, output: ToolOutput, isError: boolean): ToolResultView {
	const details = isRecord(output.details) ? output.details : {};
	const result = classify(name, details, output.content);
	if (result.view === "subagent") {
		const { status, error } = result.details;
		return { ...result, content: [], facts: "", error: stripAnsi(error ?? "").slice(0, 240),
			interruption: status === "paused" || status === "stopped" ? status : null };
	}
	const interruption = details.status === "paused" ? "paused" : details.status === "aborted" ? "stopped" : null;
	const error = isError && interruption !== "paused" ? errorSummary(details.error, output.content) : "";
	return { ...output, ...result, facts: facts(name, result, details), error, interruption };
}

