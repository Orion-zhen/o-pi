import { isRecord } from "../../../../../harness/platform/record.ts";
import { clean } from "@/ui/content/format.ts";

export function toolTarget(name: string, args: unknown): string {
	if (!isRecord(args)) return "";
	const target = name === "subagent" ? args.profile : name === "bash" || name === "powershell" ? args.command : name === "grep" || name === "find" || name === "websearch"
		? args.query : name === "webfetch" ? args.url : args.path ?? args.name;
	return typeof target === "string" ? clean(target) : "";
}
