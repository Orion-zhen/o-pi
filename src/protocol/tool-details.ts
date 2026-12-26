import { arr, bool, compile, lit, num, obj, oneOf, opt, str, union, unknown, type Static } from "@earendil-works/pi-schema";
import type { SubagentCard } from "../harness/tools/subagent/card.ts";
import { isSkillLoadDetails, type SkillLoadDetails } from "../harness/context/skills/types.ts";

// 只校验展示会读取的字段，扩展的其他数据原样保留。
const skillContent = union([str(), arr(obj({ type: lit("text"), text: str() }, { open: true }))]);
const isSkillContent = compile(skillContent).check;
export interface SkillView { view: "skill"; content: Static<typeof skillContent>; details: SkillLoadDetails }

export function skillView(content: unknown, details: unknown): SkillView | undefined {
	if (isSkillLoadDetails(details) && isSkillContent(content)) return { view: "skill", content, details };
}

const searchNotes = {
	truncated_by: opt(arr(unknown())),
	scope_errors: opt(arr(obj({ path: str(), error: obj({ message: str() }, { open: true }) }, { open: true }))),
};
const diagnostic = obj({
	severity: oneOf(["error", "warning", "information", "hint"]), line: num(), column: num(), message: str(),
	change: opt(oneOf(["new", "existing"])), code: opt(str()), hint: opt(str()),
}, { open: true });
const baseline = oneOf(["known", "unknown"]);
const diagnostics = obj({
	baseline, items: arr(diagnostic), related: opt(arr(obj({ path: str(), baseline, items: arr(diagnostic) }, { open: true }))),
}, { open: true });

export const toolDetails = {
	read: compile(obj({
		path: str(), total_lines: num(),
		segments: arr(obj({ content: str(), start_line: num(), end_line: num() }, { open: true })),
		truncated: opt(bool()), continuation: opt(obj({ lines: str() }, { open: true })),
	}, { open: true })).check,
	diff: compile(obj({ diff: str(), lsp: opt(obj({ diagnostics: opt(diagnostics) }, { open: true })) }, { open: true })).check,
	grep: compile(obj({
		regions: arr(obj({
			path: str(), declaration: opt(str()),
			display_lines: opt(arr(obj({ type: str(), line: num(), text: str() }, { open: true }))),
		}, { open: true })), ...searchNotes,
	}, { open: true })).check,
	find: compile(obj({
		matches: arr(obj({ path: str(), kind: oneOf(["directory", "file"]) }, { open: true })), ...searchNotes,
	}, { open: true })).check,
	websearch: compile(obj({
		status: lit("success"),
		results: arr(obj({ rank: num(), url: str(), title: str(), snippet: opt(str()), provider: opt(str()) }, { open: true })),
	}, { open: true })).check,
	webfetch: compile(obj({
		status: lit("success"), scope: oneOf(["static_response", "rendered"]), final_url: str(), title: opt(str()), preview: str(),
		format: str(), completeness: oneOf(["complete", "partial"]), http_status: num(),
		range: union([
			obj({ kind: lit("read"), start: num(), end: num(), total: num(), next_offset: opt(num()) }, { open: true }),
			obj({ kind: lit("find"), matches: num(), passages: arr(unknown()), next_offset: opt(num()) }, { open: true }),
		]),
	}, { open: true })).check,
};

export function richToolView(name: string, details: unknown, content: unknown) {
	switch (name) {
		case "skill": return skillView(content, details);
		case "read": if (toolDetails.read(details)) return { view: name, details } as const; break;
		case "edit": case "write": if (toolDetails.diff(details)) return { view: "diff", details } as const; break;
		case "grep": if (toolDetails.grep(details)) return { view: name, details } as const; break;
		case "find": if (toolDetails.find(details)) return { view: name, details } as const; break;
		case "websearch": if (toolDetails.websearch(details)) return { view: name, details } as const; break;
		case "webfetch": if (toolDetails.webfetch(details)) return { view: name, details } as const; break;
	}
}

export type SubagentDetails = Pick<SubagentCard, "agent" | "task" | "warnings"> & {
	status: SubagentCard["status"] | "failed" | "stopped";
	model?: string | undefined;
	thinkingLevel?: string | undefined;
	runId?: string | undefined;
	output?: string;
	error?: string | undefined;
};

export type ToolDetails =
	| { view: "raw" }
	| { view: "progress" }
	| NonNullable<ReturnType<typeof richToolView>>
	| { view: "subagent"; details: SubagentDetails };

export type WebSearchView = Extract<ToolDetails, { view: "websearch" }>["details"];
export type WebFetchView = Extract<ToolDetails, { view: "webfetch" }>["details"];
