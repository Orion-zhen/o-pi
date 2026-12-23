import { isRecord } from "../../harness/platform/record.ts";
import { stripAnsi } from "../../harness/platform/text/strip-ansi.ts";
import type { ToolActivity } from "./tool-activity.ts";

export function toolDisplayArgs(name: string, args: unknown) {
	const params = isRecord(args) ? args : {};
	const display = (target: unknown, scope?: string) => ({
		name, params, target: typeof target === "string" ? stripAnsi(target) : "", scope,
	});
	switch (name) {
		case "subagent": return display(params.profile);
		case "bash": case "powershell": return display(params.command);
		case "grep": case "find": {
			const { query, pattern, path } = params;
			const scope = typeof path === "string" ? path : Array.isArray(path) ? path.join(", ") : ".";
			return display(query ?? pattern, scope);
		}
		case "websearch": return display(params.query);
		case "webfetch": return display(params.url);
		default: return display(params.path ?? params.name);
	}
}

export function toolTarget(name: string, args: unknown): string {
	return toolDisplayArgs(name, args).target;
}

export function skillName({ output, args }: ToolActivity): string {
	const preview = output?.preview;
	return preview?.view === "skill" ? preview.details.name : toolTarget("skill", args);
}
