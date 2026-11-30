export function shortIgnoreSource(source: string): string {
	const normalized = source.replaceAll("\\", "/");
	if (normalized === "config") return "file-tools.jsonc";
	for (const name of [".git/info/exclude", ".piignore", ".gitignore", "file-tools.jsonc"]) {
		if (normalized === name || normalized.endsWith(`/${name}`)) return name;
	}
	return source;
}
