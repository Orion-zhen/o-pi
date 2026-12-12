import { arr, bool, compile, lit, num, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";

import { isSubagentCard, type SubagentCard } from "../../../harness/tools/subagent/card.ts";
import { short } from "../protocol/schema.ts";
import type { SkillLoadDetails } from "../../../harness/context/skills/types.ts";

// 只校验展示会读取的字段，扩展的其他数据原样保留。
const pathKind = oneOf(["directory", "file", "symlink", "other"]);
const searchNotes = {
	truncated_by: opt(arr(unknown())),
	scope_errors: opt(arr(obj({ path: str(), error: opt(obj({ message: str() }, { open: true })) }, { open: true }))),
};
const read = obj({
	path: str(), total_lines: num(),
	segments: arr(obj({ content: str(), start_line: num(), end_line: num() }, { open: true })),
	truncated: opt(bool()), continuation: opt(obj({ lines: str() }, { open: true })),
}, { open: true });
const diagnostic = obj({
	severity: oneOf(["error", "warning", "information", "hint"]), line: num(), column: num(), message: str(),
	change: opt(oneOf(["new", "existing"])), code: opt(str()), hint: opt(str()),
}, { open: true });
const baseline = oneOf(["known", "unknown"]);
const diagnostics = obj({
	baseline, items: arr(diagnostic), related: opt(arr(obj({ path: str(), baseline, items: arr(diagnostic) }, { open: true }))),
}, { open: true });
const diff = obj({ diff: str(), lsp: opt(obj({ diagnostics: opt(diagnostics) }, { open: true })) }, { open: true });
const grep = obj({
	regions: arr(obj({
		path: str(), declaration: opt(str()),
		display_lines: opt(arr(obj({ type: str(), line: opt(num()), text: str() }, { open: true }))),
	}, { open: true })), ...searchNotes,
}, { open: true });
const find = obj({ matches: arr(obj({ path: str(), kind: pathKind }, { open: true })), ...searchNotes }, { open: true });
const ls = obj({
	entries: arr(obj({ name: str(), type: pathKind }, { open: true })),
	truncated: bool(), continuation_hint: opt(str()),
}, { open: true });
const webSearch = obj({
	status: lit("success"),
	results: arr(obj({ rank: num(), url: str(), title: str(), snippet: opt(str()), provider: opt(str()) }, { open: true })),
}, { open: true });
const webFetch = obj({
	status: lit("success"), scope: lit("static_response"), final_url: str(), title: opt(str()), preview: str(),
	format: str(), completeness: oneOf(["complete", "partial"]), http_status: num(),
	range: union([
		obj({ kind: lit("read"), start: num(), end: num(), total: num(), next_offset: opt(num()) }, { open: true }),
		obj({ kind: lit("find"), matches: num(), passages: arr(unknown()), next_offset: opt(num()) }, { open: true }),
	]),
}, { open: true });
export type GuiSubagentDetails = Pick<SubagentCard, "agent" | "task" | "warnings"> & {
	status: SubagentCard["status"] | "failed" | "stopped";
	model?: string | undefined;
	thinkingLevel?: string | undefined;
	runId?: string | undefined;
	output?: string;
	error?: string | undefined;
};

const queryableId = compile(short).check;

/** 只投影可见字段。可打开子会话时附上查询 ID，不发送宿主路径。 */
export function subagentSummary(run: SubagentCard): GuiSubagentDetails {
	const { runId, agent, task, warnings, status } = run;
	const identity = { agent, task, warnings };
	if (status === "pending") return { ...identity, status };
	const activity = { ...identity, model: run.model, thinkingLevel: run.thinkingLevel,
		runId: run.sessionFile && queryableId(runId) ? runId : undefined };
	if (status === "running") return { ...activity, status };
	return { ...activity, output: run.output.slice(0, 320), error: run.error,
		status: run.error === "subagent aborted" ? "stopped" : run.error !== undefined ? "failed" : "completed" };
}
export type GuiWebSearch = Static<typeof webSearch>;
export type GuiWebFetch = Static<typeof webFetch>;
export type ToolDetails =
	| { view: "raw" }
	| { view: "progress" }
	| { view: "skill"; details: SkillLoadDetails }
	| { view: "read"; details: Static<typeof read> }
	| { view: "diff"; details: Static<typeof diff> }
	| { view: "grep"; details: Static<typeof grep> }
	| { view: "find"; details: Static<typeof find> }
	| { view: "ls"; details: Static<typeof ls> }
	| { view: "websearch"; details: GuiWebSearch }
	| { view: "webfetch"; details: GuiWebFetch }
	| { view: "subagent"; details: GuiSubagentDetails };

export const toolDetails = {
	read: compile(read).check, diff: compile(diff).check, grep: compile(grep).check,
	find: compile(find).check, ls: compile(ls).check,
	websearch: compile(webSearch).check, webfetch: compile(webFetch).check, subagent: isSubagentCard,
};
