import { isRecord } from "../../../platform/record.ts";
import { clean } from "../text.ts";

export function toolTarget(name: string, args: unknown): string {
	if (!isRecord(args)) return "";
	const target = name === "subagent" ? args.profile : name === "bash" || name === "powershell" ? args.command : name === "grep" || name === "find" || name === "websearch"
		? args.query : name === "webfetch" ? args.url : args.path ?? args.name;
	return typeof target === "string" ? clean(target) : "";
}
