import { countTextTokensSync } from "../../../context/token-counter.ts";
import type { GrepDetails } from "../grep/types.ts";
import { formatErrorModelResult } from "./model-output.ts";
import { presentReadResult } from "./present-read.ts";
import { formatCompactLsResult } from "../ls/presenter.ts";
import { formatWriteModelResult } from "../write/presenter.ts";
import { formatEditModelResult } from "../edit/presenter.ts";
import { formatFindResult } from "../find/presenter.ts";
import { formatCompactGrepResult } from "../grep/presenter.ts";
import { findStructuredOutput, grepStructuredOutput } from "./search-output.ts";
import type { FileDetails } from "../workspace/calls.ts";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { isFailed, type ToolOutcome } from "../shared/result.ts";

const content = (text: string) => [{ type: "text" as const, text }];
type PresentedDetails = FileDetails & { grep: GrepDetails };
const presenters: { [K in keyof FileDetails]: (details: FileDetails[K], modelId?: string) => AgentToolResult<PresentedDetails[K]> } = {
	read: presentReadResult,
	ls: result => {
		const details = result.truncated ? { ...result, entryLimitReached: result.returned_entries } : result;
		return { details, content: content(formatCompactLsResult(details)) };
	},
	find: details => ({ details, content: content(formatFindResult(details)), structuredContent: findStructuredOutput(details) }),
	grep: (result, modelId) => {
		const text = formatCompactGrepResult(result);
		const details = { ...result, approx_tokens: countTextTokensSync(text, modelId ? { modelId } : {}).tokens };
		return { details, content: content(text), structuredContent: grepStructuredOutput(result) };
	},
	write: details => ({ details, content: content(formatWriteModelResult(details)) }),
	edit: details => ({ details, content: content(formatEditModelResult(details)) }),
};

/** 同一份结果生成模型、界面和结构化视图，不在 SSH 上传输重复的正文或图片。 */
export function presentFileResult<K extends keyof FileDetails>(name: K, details: ToolOutcome<FileDetails[K]>, modelId?: string) {
	if (isFailed(details)) return { content: content(formatErrorModelResult(details)), details, isError: true };
	return presenters[name](details, modelId);
}
