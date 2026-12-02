import type { TranscriptItem } from "./transcript-items.ts";
import { toolTarget } from "../tools/tool-target.ts";

export function summarizeActivity(items: TranscriptItem[]) {
	const skills = new Set<string>();
	let thoughts = 0, tools = 0, failures = 0;
	let pruned = false, count = 0;
	for (const item of items) {
		if (item.kind === "text" && item.answer) continue;
		count++;
		if (item.kind === "thinking") thoughts++;
		if (item.kind !== "tool") continue;
		tools++;
		if (item.tool.state === "failed") failures++;
		pruned ||= item.pruned;
		if (item.tool.name === "skill") {
			const preview = item.tool.output?.preview;
			const name = preview?.view === "skill" ? preview.details.name : toolTarget("skill", item.tool.args);
			if (name) skills.add(name);
		}
	}
	const counts = [
		thoughts ? `${thoughts} 段思考` : "",
		skills.size ? `${skills.size} 个技能` : "",
		tools ? `${tools} 次工具调用` : "",
		failures ? `${failures} 次失败` : "",
	].filter(Boolean).join(" · ");
	return { counts, pruned, count, activityOnly: count > 0 && thoughts + tools === count };
}
