import type { TranscriptItem } from "./items.ts";
import { skillName } from "./tool-target.ts";

export function summarizeActivity(items: TranscriptItem[]) {
	const skills = new Set<string>();
	let thoughts = 0, subagents = 0, tools = 0, failures = 0;
	let pruned = false, count = 0;
	let active: "thinking" | "tool" | undefined;
	for (const item of items) {
		if (item.kind === "text" && item.answer) continue;
		count++;
		if (item.kind === "thinking") {
			thoughts++;
			if (item.active) active = "thinking";
		}
		if (item.kind !== "tool") continue;
		tools++;
		if (item.tool.state === "preparing" || item.tool.state === "pending" || item.tool.state === "running") active = "tool";
		if (item.tool.name === "subagent") subagents++;
		if (item.tool.state === "failed") failures++;
		pruned ||= item.pruned;
		if (item.tool.name === "skill") {
			const name = skillName(item.tool);
			if (name) skills.add(name);
		}
	}
	const counts = [
		{ label: "思考", value: thoughts, unit: "段" },
		{ label: "技能", value: skills.size, unit: "个" },
		{ label: "子代理", value: subagents, unit: "个" },
		{ label: "工具调用", value: tools, unit: "次" },
		{ label: "失败", value: failures, unit: "次" },
	].filter(item => item.value > 0);
	return { counts, active, pruned, count, activityOnly: count > 0 && thoughts + tools === count };
}
