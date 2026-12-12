function quoteArgument(value: string): string {
	if (/^[\w./:@-]+$/u.test(value)) return value;
	const escaped = process.platform === "win32" ? value.replace(/['‘’‚‛]/gu, "'$&") : value.replaceAll("'", "'\\''");
	return `'${escaped}'`;
}

export function resumeHint(targetArgs: string[], session: string, flags: string[]) {
	return ["opi", ...targetArgs, "--session", session, ...flags].map(quoteArgument).join(" ");
}
