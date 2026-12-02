import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { Box, Text } from "@earendil-works/pi-tui";
import { formatToolCard } from "../../components/tool-card.ts";
import { formatChars, joinParts } from "../../components/text.ts";
import { isSkillLoadDetails, SKILL_CONTEXT_MESSAGE, type SkillLoadDetails, type SkillToolErrorDetails } from "../../../harness/skill-context/types.ts";

import { fallbackTextResult, textComponent, type TextRenderContext, type ToolResult } from "../text-result.ts";

export function registerSkillMessageRenderer(pi: Pick<ExtensionAPI, "registerMessageRenderer">): void {
	pi.registerMessageRenderer(SKILL_CONTEXT_MESSAGE, (message, { expanded }, theme) => {
		if (!isSkillLoadDetails(message.details)) return undefined;
		const box = new Box(1, 1, (text) => theme.bg("customMessageBg", text));
		box.addChild(new Text(formatSkillSuccess(message.details, expanded, theme, true), 0, 0));
		return box;
	});
}

export function renderSkillCall(args: unknown, theme: Pick<Theme, "fg" | "bold">, context: Pick<TextRenderContext, "lastComponent" | "isPartial">): Text {
	const text = textComponent(context.lastComponent);
	text.setText(context.isPartial === false
		? ""
		: formatToolCard({ tool: "skill", status: "running", target: skillNameFromArgs(args), summary: "loading" }, theme));
	return text;
}

export function renderSkillResult(
	result: ToolResult,
	options: { expanded: boolean },
	theme: Pick<Theme, "fg" | "bold">,
	context: Pick<TextRenderContext, "lastComponent" | "args">,
): Text {
	const text = textComponent(context.lastComponent);
	const details = result.details;
	if (isSkillLoadDetails(details)) {
		text.setText(formatSkillSuccess(details, options.expanded, theme, false));
	} else if (isSkillToolErrorDetails(details)) {
		text.setText(formatToolCard({
			tool: "skill",
			status: "error",
			target: skillNameFromArgs(context.args),
			summary: `${details.error.code}: ${details.error.message}`,
		}, theme));
	} else {
		text.setText(fallbackTextResult(result, options.expanded, theme));
	}
	return text;
}

function formatSkillSuccess(
	details: SkillLoadDetails,
	expanded: boolean,
	theme: Pick<Theme, "fg" | "bold">,
	includeLoadedBy: boolean,
): string {
	const { deduplicated } = details;
	const summary = joinParts([
		deduplicated ? "already loaded" : "loaded",
		details.scope,
		includeLoadedBy ? details.loadedBy : undefined,
		formatChars(details.chars),
	]);
	const card = formatToolCard({
		tool: "skill",
		status: deduplicated ? "warning" : "success",
		target: details.name,
		summary,
	}, theme);
	if (!expanded) return card;
	return `${card}\n\n  Root            ${details.root}\n  Content hash    ${details.contentHash}`;
}

function skillNameFromArgs(value: unknown): string {
	if (typeof value !== "object" || value === null || !("name" in value)) return "...";
	return typeof value.name === "string" && value.name.trim() !== "" ? value.name : "...";
}

function isSkillToolErrorDetails(value: unknown): value is SkillToolErrorDetails {
	if (typeof value !== "object" || value === null || !("status" in value) || value.status !== "failed" || !("error" in value)) return false;
	const error = value.error;
	return typeof error === "object" && error !== null
		&& "code" in error && typeof error.code === "string"
		&& "message" in error && typeof error.message === "string";
}
