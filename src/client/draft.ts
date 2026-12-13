export function editDraft(current: string, text: string, mode: "replace" | "prepend"): string {
	return mode === "prepend" ? [text, current].filter(part => part.trim()).join("\n\n") : text;
}
