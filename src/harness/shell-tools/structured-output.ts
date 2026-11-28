import type { ShellStructuredOutput } from "./output-schema.ts";
import type { CapturedPreview } from "./types.ts";
import { decodeUtf8Prefix, takeHeadBytes, takeTailBytes, trimLeadingUtf8Continuation } from "./utf8.ts";

export const SHELL_STRUCTURED_BYTES = 1024 * 1024;
/** 脚本读取原始文本，独立于模型摘要。超过预算只保留 UTF-8 完整的头尾。 */
export function shellStructuredPreview(preview: CapturedPreview): Pick<ShellStructuredOutput, "output" | "truncated"> {
	const marker = "\n[output omitted]\n";
	const budget = Math.floor((SHELL_STRUCTURED_BYTES - Buffer.byteLength(marker)) / 2);
	const head = preview.kind === "complete" ? preview.bytes.toString("utf8") : decodeUtf8Prefix(preview.head);
	const truncated = preview.kind === "split" || Buffer.byteLength(head) > SHELL_STRUCTURED_BYTES;
	const tail = preview.kind === "complete" ? head : trimLeadingUtf8Continuation(preview.tail).toString("utf8");
	return {
		output: truncated ? takeHeadBytes(head, budget) + marker + takeTailBytes(tail, budget) : head,
		truncated,
	};
}
