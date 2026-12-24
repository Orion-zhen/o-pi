import type { ClientQueryResults } from "../../../../protocol/queries.ts";

export function download({ name, content, mimeType }: ClientQueryResults["export"]): void {
	const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
	const link = document.createElement("a");
	link.href = url; link.download = name; link.click();
	setTimeout(() => URL.revokeObjectURL(url), 1000);
}
