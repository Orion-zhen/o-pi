import { generateDiffString } from "./display-diff.ts";

export function textDiff(before: string, after: string) {
	return generateDiffString(before.replace(/\r\n?/gu, "\n"), after.replace(/\r\n?/gu, "\n"));
}
