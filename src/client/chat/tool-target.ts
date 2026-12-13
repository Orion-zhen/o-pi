import { isRecord } from "../../harness/platform/record.ts";
import { stripAnsi } from "../../harness/platform/text/strip-ansi.ts";

export function toolTarget(name: string, args: unknown): string {
	if (!isRecord(args)) return "";
	const target = name === "subagent" ? args.profile : name === "bash" || name === "powershell" ? args.command : name === "grep" || name === "find" || name === "websearch"
		? args.query : name === "webfetch" ? args.url : args.path ?? args.name;
	return typeof target === "string" ? stripAnsi(target) : "";
}
