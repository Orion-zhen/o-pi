import { clean, record } from "@/ui/content/format.ts";

export function toolTarget(name: string, args: unknown): string {
	if (!record(args)) return "";
	const target = name === "subagent" ? args.profile : name === "bash" || name === "powershell" ? args.command : name === "grep" || name === "find" || name === "websearch"
		? args.query : name === "webfetch" ? args.url : args.path ?? args.name;
	return typeof target === "string" ? clean(target) : "";
}
