import type { FileResourceRef } from "../../protocol/workspace.ts";

export function fileResourceUrl({ clientId, token }: FileResourceRef): string {
	return `/api/file?client=${clientId}&token=${token}`;
}
