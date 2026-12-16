import type { ShellStructuredOutput } from "./schema.ts";
import type { CapturedPreview } from "../types.ts";
import { decodeUtf8Prefix, takeHeadBytes, takeTailBytes, trimLeadingUtf8Continuation } from "./utf8.ts";

export const SHELL_STRUCTURED_BYTES = 1024 * 1024;
/** 脚本读取原始文本，独立于模型摘要。超过预算只保留 UTF-8 完整的头尾。 */
export function shellStructuredPreview(preview: CapturedPreview): Pick<ShellStructuredOutput, "output" | "truncated"> {
	if (preview.kind === "complete") {
		const text = preview.bytes.toString("utf8");
		if (Buffer.byteLength(text) <= SHELL_STRUCTURED_BYTES) return { output: text, truncated: false };
		return truncatedPreview(text, text);
	}
	return truncatedPreview(decodeUtf8Prefix(preview.head), trimLeadingUtf8Continuation(preview.tail).toString("utf8"));
}

function truncatedPreview(head: string, tail: string) {
	const marker = "\n[output omitted]\n";
	const budget = Math.floor((SHELL_STRUCTURED_BYTES - Buffer.byteLength(marker)) / 2);
	return { output: takeHeadBytes(head, budget) + marker + takeTailBytes(tail, budget), truncated: true };
}
