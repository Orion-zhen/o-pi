export const GENERAL_AGENT = "general";

export function subagentChildMode() {
	const mode = process.env.PI_SUBAGENT_CHILD;
	return mode === "general" || mode === "preset" ? mode : undefined;
}
