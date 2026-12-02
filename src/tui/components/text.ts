import { stripTerminalSequences } from "../../harness/presentation/terminal-text.ts";

/** 清理 ANSI、OSC 和终端控制字符，避免外部文本污染 TUI。 */
export function cleanText(value: string): string {
	return stripTerminalSequences(value)
		.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, " ");
}

/** 压缩空白为单空格，适合工具卡片摘要。 */
export function compactWhitespace(value: string): string {
	return cleanText(value).replace(/\s+/g, " ").trim();
}

/** 按 Unicode 码点截断尾部。 */
export function truncateEnd(value: string, maxChars: number): string {
	const chars = [...value];
	if (chars.length <= maxChars) return value;
	return `${chars.slice(0, maxChars - 1).join("")}…`;
}

/** 中间截断，保留目标路径、URL 或命令的首尾关键信息。 */
export function truncateMiddle(value: string, maxChars: number): string {
	const chars = [...value];
	if (chars.length <= maxChars) return value;
	const keep = maxChars - 1;
	const head = Math.ceil(keep / 2);
	const tail = Math.floor(keep / 2);
	return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}

/** 毫秒转短耗时，供工具卡片和 footer 使用。 */
export function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms < 0) return "";
	if (ms < 1000) return `${Math.round(ms)}ms`;
	if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
	const minutes = Math.floor(ms / 60_000);
	const seconds = Math.round((ms % 60_000) / 1000);
	return `${minutes}m${seconds > 0 ? `${seconds}s` : ""}`;
}

/** 字节数转短文本。 */
export function formatBytes(value: number): string {
	if (value < 1024) return `${Math.round(value)} B`;
	const scaled = (amount: number, unit: string) => `${amount.toFixed(amount < 10 ? 1 : 0)} ${unit}`;
	if (value < 1024 ** 2) return scaled(value / 1024, "KB");
	if (value < 1024 ** 3) return scaled(value / 1024 ** 2, "MB");
	return scaled(value / 1024 ** 3, "GB");
}

/** 字符数转短文本；用于网页和写文件摘要。 */
export function formatChars(value: number): string {
	const count = value < 1000 ? Math.round(value) : `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
	return `${count} chars`;
}

/** 过滤空项后用分隔符连接。 */
export function joinParts(parts: readonly (string | undefined)[], separator = " · "): string {
	return parts.filter(Boolean).join(separator);
}
