export const CODEX_SPEEDS = ["normal", "fast", "ultrafast"] as const;
export type CodexSpeed = typeof CODEX_SPEEDS[number];

export function isCodexSpeed(value: unknown): value is CodexSpeed {
	return CODEX_SPEEDS.some((speed) => speed === value);
}
