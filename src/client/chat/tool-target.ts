import { isRecord } from "../../harness/platform/record.ts";
import { stripAnsi } from "../../harness/platform/text/strip-ansi.ts";
import type { ToolActivity } from "./tool-activity.ts";

function targetValue(name: string, args: Record<string, unknown>) {
	switch (name) {
		case "subagent": return args.profile;
		case "bash": case "powershell": return args.command;
		case "grep": case "find": case "websearch": return args.query;
		case "webfetch": return args.url;
		default: return args.path ?? args.name;
	}
}

export function toolTarget(name: string, args: unknown): string {
	if (!isRecord(args)) return "";
	const target = targetValue(name, args);
	return typeof target === "string" ? stripAnsi(target) : "";
}

export function skillName({ output, args }: ToolActivity): string {
	const preview = output?.preview;
	return preview?.view === "skill" ? preview.details.name : toolTarget("skill", args);
}
