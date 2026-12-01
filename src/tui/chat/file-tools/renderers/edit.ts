import { renderDiff, type Theme } from "@earendil-works/pi-coding-agent";
import { Box, Spacer, Text } from "@earendil-works/pi-tui";
import { formatToolCard } from "../../../components/tool-card.ts";
import { formatChars, joinParts } from "../../../components/text.ts";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { editResultSchema, type EditPreviewSuccess } from "../../../../harness/file-tools/edit/types.ts";
import type { FailedResult } from "../../../../harness/file-tools/shared/result.ts";
import { isPlainRecord } from "../../../../harness/file-tools/pi/guards.ts";
import { isMutationProgress, type MutationPostProcessProgressDetails } from "../../../../harness/file-tools/pi/progress.ts";
import { formatDiffStats, formatLspDiagnostics, formatLspSummary, formatMutationPostProcessSummary } from "./diagnostics.ts";
import { formatFailureCard, isFailedDetails } from "./shared.ts";

const editCard = Type.Pick(editResultSchema, ["status", "path", "diff", "replacements", "lsp"]);

type EditPreview = EditPreviewSuccess | FailedResult;

class EditCallComponent extends Box {
	preview: EditPreview | undefined;
	previewArgsKey: string | undefined;
	previewPending = false;
	settledError = false;
	phase: "editing" = "editing";
	postProcess: MutationPostProcessProgressDetails | undefined;
	progressDiff: string | undefined;

	constructor() {
		super(1, 1);
	}
}

interface EditCallContext {
	lastComponent?: unknown;
	state: { callComponent?: EditCallComponent };
	argsComplete: boolean;
	cwd: string;
	outputPad: number;
	expanded: boolean;
	isPartial: boolean;
	invalidate(): void;
}

interface EditResultContext {
	lastComponent?: unknown;
	state: { callComponent?: EditCallComponent };
	args: unknown;
	outputPad: number;
}

export function renderEditCall(args: unknown, theme: Theme, context: EditCallContext, previewLocal = true): Text | EditCallComponent {
	if (context.isPartial === false) return new Text("", 0, 0);
	const component = getEditCallComponent(context.state, context.lastComponent, context.outputPad);
	const argsKey = context.argsComplete ? JSON.stringify(args) : undefined;
	if (component.previewArgsKey !== argsKey) {
		component.preview = undefined;
		component.previewArgsKey = argsKey;
		component.previewPending = false;
		component.settledError = false;
		component.phase = "editing";
		component.postProcess = undefined;
		component.progressDiff = undefined;
	}
	if (previewLocal && argsKey !== undefined && component.preview === undefined && !component.previewPending) {
		component.previewPending = true;
		void import("../../../../harness/file-tools/pi/preview-edit.ts")
			.then(({ previewEditWorkspace }) => previewEditWorkspace(context.cwd, args))
			.catch(previewException)
			.then((preview) => {
				if (component.previewArgsKey === argsKey) {
					component.preview = preview;
					component.previewPending = false;
					context.invalidate();
				}
			});
	}
	return buildEditCallComponent(component, args, theme, context.expanded);
}

export function renderEditResult(
	result: { details?: unknown },
	options: { expanded: boolean; isPartial: boolean },
	theme: Theme,
	context: EditResultContext,
): Text | Box {
	const details = result.details;
	const callComponent = getEditCallComponent(context.state, undefined, context.outputPad);
	if (options.isPartial) {
		if (isMutationProgress(details)) {
			if (details.status === "editing") callComponent.postProcess = undefined;
			else if (details.status === "post-processing") callComponent.postProcess = details;
			if (details.diff !== undefined) callComponent.progressDiff = details.diff;
		}
		buildEditCallComponent(callComponent, context.args, theme, options.expanded);
		return new Text("", 0, 0);
	}

	if (isFailedDetails(details)) {
		callComponent.settledError = true;
	}
	buildEditCallComponent(callComponent, context.args, theme, options.expanded);

	const component = context.lastComponent instanceof Box ? context.lastComponent : new Box(context.outputPad, 1);
	component.setPaddingX(context.outputPad);
	component.clear();
	component.setBgFn(editResultBg(details, theme));
	const output = formatEditResult(details, theme, context.args, options.expanded);
	if (output === undefined) return component;
	component.addChild(new Text(output, 0, 0));
	return component;
}

function getEditCallComponent(state: { callComponent?: EditCallComponent }, lastComponent: unknown, outputPad: number): EditCallComponent {
	const component = lastComponent instanceof EditCallComponent ? lastComponent : state.callComponent ?? new EditCallComponent();
	component.setPaddingX(outputPad);
	state.callComponent = component;
	return component;
}

function buildEditCallComponent(component: EditCallComponent, args: unknown, theme: Theme, expanded: boolean): EditCallComponent {
	component.setBgFn(editHeaderBg(component.preview, component.settledError, theme));
	component.clear();
	component.addChild(new Text(formatEditCall(component, args, theme), 0, 0));
	if (!expanded) return component;
	if (component.preview?.status === "failed") {
		component.addChild(new Spacer(1));
		component.addChild(new Text(theme.fg("error", formatEditError(component.preview)), 0, 0));
		return component;
	}
	const diff = component.progressDiff ?? component.preview?.diff;
	if (diff !== undefined && diff !== "") {
		component.addChild(new Spacer(1));
		component.addChild(new Text(renderDiff(diff), 0, 0));
	}
	return component;
}

function editHeaderBg(
	preview: EditPreview | undefined,
	settledError: boolean,
	theme: Theme,
): ((text: string) => string) | undefined {
	if (preview?.status === "failed") return (text) => theme.bg("toolErrorBg", text);
	if (settledError) return (text) => theme.bg("toolErrorBg", text);
	return (text) => theme.bg("toolPendingBg", text);
}

function editResultBg(details: unknown, theme: Theme): (text: string) => string {
	if (isFailedDetails(details)) return (text) => theme.bg("toolErrorBg", text);
	if (Check(editCard, details)) return (text) => theme.bg("toolSuccessBg", text);
	return (text) => theme.bg("toolPendingBg", text);
}

function formatEditResult(details: unknown, theme: Theme, args: unknown, expanded: boolean): string | undefined {
	if (isFailedDetails(details)) return formatFailureCard("edit", editTarget(args), details, args, expanded, theme);
	if (!Check(editCard, details)) return undefined;
	const header = formatToolCard({
		tool: "edit",
		status: "success",
		target: details.path,
		summary: joinParts(["done", formatDiffStats(details.diff), `${details.replacements} replacements`, formatLspSummary(details.lsp?.diagnostics)]),
	}, theme);
	const diff = details.diff === "" ? undefined : renderDiff(details.diff);
	if (!expanded) return header;
	const diagnostics = formatLspDiagnostics(details.lsp?.diagnostics, theme);
	return [header, diff, diagnostics].filter((part): part is string => part !== undefined).join("\n\n");
}

function formatEditError(result: FailedResult): string {
	return `${result.error.code}: ${result.error.message}`;
}

function previewException(error: unknown): FailedResult {
	return {
		status: "failed",
		error: {
			code: "INVALID_OPERATION",
			message: error instanceof Error ? error.message : String(error),
		},
	};
}

function formatEditCall(component: EditCallComponent, args: unknown, theme: Pick<Theme, "fg" | "bold">): string {
	const input = editInputStats(args);
	const diff = component.progressDiff ?? (component.preview?.status === "preview" ? component.preview.diff : undefined);
	return formatToolCard({
		tool: "edit",
		status: "running",
		target: editTarget(args),
		summary: joinParts([
			component.postProcess === undefined ? component.phase : formatMutationPostProcessSummary(component.postProcess),
			diff === undefined ? undefined : formatDiffStats(diff),
			input === undefined ? undefined : `${input.replacements} replacements`,
			input === undefined ? undefined : `${input.lines} lines`,
			input === undefined ? undefined : formatChars(input.chars),
		]),
	}, theme);
}

interface EditInputStats {
	replacements: number;
	lines: number;
	chars: number;
}

function editInputStats(args: unknown): EditInputStats | undefined {
	if (!isPlainRecord(args) || !Array.isArray(args["edits"])) return undefined;
	let lines = 0;
	let chars = 0;
	for (const edit of args["edits"]) {
		if (!isPlainRecord(edit)) continue;
		for (const key of ["old", "new"] as const) {
			const value = edit[key];
			if (typeof value !== "string") continue;
			chars += value.length;
			lines += value === "" ? 0 : value.split(/\r\n?|\n/).length;
		}
	}
	return { replacements: args["edits"].length, lines, chars };
}

function editTarget(args: unknown): string {
	return isPlainRecord(args) && typeof args["path"] === "string" && args["path"].length > 0 ? args["path"] : "file";
}
