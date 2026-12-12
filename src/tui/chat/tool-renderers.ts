import type { ToolRenderers } from "../render.ts";
import { renderShellCall, renderShellResult } from "./shell-tools/renderer.ts";
import {
	renderLsCall, renderLsResult, renderFindCall, renderFindResult, renderGrepCall, renderGrepResult,
	renderReadCall, renderReadResult, renderWriteResult, renderEditCall, renderEditResult,
} from "./file-tools/index.ts";
import { renderSkillCall, renderSkillResult } from "./skill-context/renderer.ts";
import { renderSubagentCall, renderSubagentResult } from "./subagent/renderer.ts";
import { webFetchRenderers } from "./web-tools/webfetch.ts";
import { webSearchRenderers } from "./web-tools/websearch.ts";

const renderers = new Map<string, ToolRenderers>([
	["ls", { renderCall: renderLsCall, renderResult: renderLsResult }],
	["find", { renderCall: renderFindCall, renderResult: renderFindResult }],
	["grep", { renderCall: renderGrepCall, renderResult: renderGrepResult }],
	["read", { renderCall: renderReadCall, renderResult: renderReadResult }],
	["write", { renderResult: renderWriteResult }],
	["bash", { renderCall: renderShellCall, renderResult: renderShellResult }],
	["powershell", { renderCall: (args, theme, ctx) => renderShellCall(args, theme, ctx, "PS>"), renderResult: renderShellResult }],
	["websearch", webSearchRenderers],
	["webfetch", webFetchRenderers],
	["skill", { renderCall: renderSkillCall, renderResult: renderSkillResult }],
	["subagent", { renderCall: renderSubagentCall, renderResult: renderSubagentResult }],
]);

export function toolRenderer(name: string, previewLocal: boolean): ToolRenderers | undefined {
	if (name === "edit") return {
		renderShell: "self", renderResult: renderEditResult,
		renderCall: (args, theme, ctx) => renderEditCall(args, theme, ctx, previewLocal),
	};
	return renderers.get(name);
}
