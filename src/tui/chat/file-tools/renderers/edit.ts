import { renderDiff, type Theme, type ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import { Box, Spacer, Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
import { formatToolCard } from "../../../components/tool-card.ts";
import { formatChars, joinParts } from "../../../components/text.ts";
import { fallbackTextResult, type TextRenderContext, type ToolResult } from "../../text-result.ts";
import { formatFileError } from "../../../../harness/file-tools/pi/model-output.ts";
import { failureSchema } from "../../../../harness/file-tools/shared/errors.ts";
import { editResultSchema } from "../../../../harness/file-tools/edit/types.ts";
import { isPlainRecord } from "../../../../harness/file-tools/pi/guards.ts";
import { isMutationProgress, type MutationProgressDetails } from "../../../../harness/file-tools/pi/progress.ts";
import { formatDiffStats, formatLspDiagnostics, formatLspSummary, formatMutationPostProcessSummary } from "./diagnostics.ts";
import { formatFailureCard } from "./shared.ts";

const editCard = Type.Pick(editResultSchema, ["status", "path", "diff", "replacements", "lsp"]);
interface EditContext extends TextRenderContext {
	state: { call?: EditCallComponent };
	argsComplete: boolean;
	outputPad: number;
	expanded: boolean;
	invalidate(): void;
}

class EditCallComponent extends Box {
	previewStarted = false;
	preview: Awaited<ReturnType<typeof loadEditPreview>> | undefined;
	progress: MutationProgressDetails | undefined;
}

async function loadEditPreview(cwd: string, args: unknown) {
	try {
		const { previewEditWorkspace } = await import("../../../../harness/file-tools/pi/preview-edit.ts");
		const result = await previewEditWorkspace(cwd, args);
		return result.status === "failed" ? { error: `${result.error.code}: ${formatFileError(result)}` } : { diff: result.diff };
	} catch (error) {
		return { error: `Preview unavailable: ${error instanceof Error ? error.message : String(error)}` };
	}
}

export function renderEditCall(args: unknown, theme: Theme, context: EditContext, previewLocal: boolean): Text | Box {
	if (!context.isPartial) {
		delete context.state.call;
		return new Text("", 0, 0);
	}
	const component = context.state.call ??= new EditCallComponent(context.outputPad, 1);
	component.setPaddingX(context.outputPad);
	if (previewLocal && context.argsComplete && !component.previewStarted) {
		component.previewStarted = true;
		void loadEditPreview(context.cwd, args).then(preview => {
			if (context.state.call !== component) return;
			component.preview = preview;
			context.invalidate();
		});
	}
	updateEditCall(component, args, theme, context.expanded);
	return component;
}

export function renderEditResult(result: ToolResult, { expanded, isPartial }: ToolRenderResultOptions, theme: Theme, context: EditContext): Text | Box {
	const details = result.details;
	if (isPartial) {
		const call = context.state.call;
		if (call && isMutationProgress(details)) {
			call.progress = details;
			updateEditCall(call, context.args, theme, expanded);
		}
		return new Text("", 0, 0);
	}

	const box = context.lastComponent instanceof Box ? context.lastComponent : new Box(context.outputPad, 1);
	box.clear();
	box.setPaddingX(context.outputPad);
	const success = Check(editCard, details);
	const output = success ? formatEditSuccess(details, expanded, theme)
		: Check(failureSchema, details) && (details.error.code === "EDIT_VALIDATION_FAILED" || details.error.edit_index !== undefined)
			? [formatToolCard({ tool: "edit", status: "error", target: editTarget(context.args), summary: details.error.code }, theme), formatFileError(details)].join("\n")
			: formatFailureCard("edit", editTarget(context.args), details, context.args, expanded, theme) ?? fallbackTextResult(result, true, theme);
	box.setBgFn(text => theme.bg(success ? "toolSuccessBg" : "toolErrorBg", text));
	box.addChild(new Text(output, 0, 0));
	return box;
}

function updateEditCall(component: EditCallComponent, args: unknown, theme: Theme, expanded: boolean): void {
	const { preview, progress } = component;
	const diff = progress?.diff ?? preview?.diff;
	const input = editInputStats(args);
	const header = formatToolCard({
		tool: "edit", status: "running", target: editTarget(args),
		summary: joinParts([
			progress?.status === "post-processing" ? formatMutationPostProcessSummary(progress) : "editing",
			diff === undefined ? undefined : formatDiffStats(diff),
			...(input ? [`${input.replacements} replacements`, `${input.lines} lines`, formatChars(input.chars)] : []),
		]),
	}, theme);
	component.setBgFn(text => theme.bg(preview?.error !== undefined ? "toolErrorBg" : "toolPendingBg", text));
	component.clear();
	component.addChild(new Text(header, 0, 0));
	if (!expanded) return;
	const body = preview?.error !== undefined ? theme.fg("error", preview.error) : diff && renderDiff(diff);
	if (body) {
		component.addChild(new Spacer(1));
		component.addChild(new Text(body, 0, 0));
	}
}

function formatEditSuccess(details: Static<typeof editCard>, expanded: boolean, theme: Theme): string {
	const header = formatToolCard({
		tool: "edit", status: "success", target: details.path,
		summary: joinParts(["done", formatDiffStats(details.diff), `${details.replacements} replacements`, formatLspSummary(details.lsp?.diagnostics)]),
	}, theme);
	if (!expanded) return header;
	const diff = details.diff === "" ? undefined : renderDiff(details.diff);
	return [header, diff, formatLspDiagnostics(details.lsp?.diagnostics, theme)].filter(part => part !== undefined).join("\n\n");
}

function editInputStats(args: unknown) {
	if (!isPlainRecord(args) || !Array.isArray(args.edits)) return undefined;
	let lines = 0;
	let chars = 0;
	for (const edit of args.edits) {
		if (!isPlainRecord(edit)) continue;
		for (const value of [edit.old, edit.new]) {
			if (typeof value !== "string" || value === "") continue;
			chars += value.length;
			lines += value.split(/\r\n?|\n/).length;
		}
	}
	return { replacements: args.edits.length, lines, chars };
}

function editTarget(args: unknown): string {
	return isPlainRecord(args) && typeof args.path === "string" && args.path.length > 0 ? args.path : "file";
}
