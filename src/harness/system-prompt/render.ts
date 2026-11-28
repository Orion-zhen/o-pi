export function escapeXml(value: string): string {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function normalizeLineEndings(value: string): string {
	return value.replace(/\r\n?/g, "\n");
}
