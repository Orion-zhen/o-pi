import { generateDiffString } from "@earendil-works/pi-coding-agent";

export function textDiff(before: string, after: string) {
	return generateDiffString(before.replace(/\r\n?/gu, "\n"), after.replace(/\r\n?/gu, "\n"));
}
