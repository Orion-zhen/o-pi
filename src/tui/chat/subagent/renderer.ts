import { Container, Text } from "@earendil-works/pi-tui";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { isSubagentCard } from "../../../harness/subagent/card.ts";
import { formatToolCard } from "../../components/tool-card.ts";
import { cleanText, formatDuration, joinParts } from "../../components/text.ts";

export function renderSubagentCall(): Text { return new Text("", 0, 0); }

type Options = { expanded: boolean; isPartial: boolean };
export function renderSubagentResult(result: { content: Array<{ type: string; text?: string }>; details?: unknown }, { expanded, isPartial }: Options, theme: Theme): Container | Text {
	if (!isSubagentCard(result.details)) return new Text(result.content[0]?.text ?? "(no output)", 0, 0);
	const run = result.details;
	const card = new Container();
	const state = run.status === "pending" ? "queued" : run.status === "running" ? run.currentTool ?? "running" : run.error ?? "done";
	const status = isPartial ? "running" : run.status === "completed" && run.error ? "error" : "success";
	const duration = run.status === "pending" ? undefined : formatDuration(run.durationMs);
	card.addChild(new Text(formatToolCard({ tool: "subagent", status, target: joinParts([run.agent, state, duration], " · "), summary: run.task }, theme), 0, 0));
	if (!expanded) return card;
	card.addChild(new Text(cleanText(run.task), 0, 0));
	if (run.status === "completed") {
		if (run.output) card.addChild(new Text(cleanText(run.output), 0, 0));
		if (run.stderr) card.addChild(new Text(theme.fg("error", cleanText(run.stderr)), 0, 0));
	}
	if (run.status !== "pending" && run.sessionFile) card.addChild(new Text(`Session: ${run.sessionFile}`, 0, 0));
	return card;
}
