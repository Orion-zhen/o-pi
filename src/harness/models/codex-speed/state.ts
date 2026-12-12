import type { SessionEntry } from "../../session/history/types.ts";
import type { WorkspaceSession } from "../../session/workspace-session.ts";
import { isCodexSpeed, type CodexSpeed } from "./types.ts";

export const CODEX_SPEED_ENTRY = "codex-speed";

export function supportsCodexSpeed(provider: string | undefined): boolean {
	return provider === "openai" || provider === "openai-codex";
}

/** 只读取当前分支，不为其他提供方应用速度偏好。 */
export function getCodexSpeed(provider: string | undefined, branch: readonly SessionEntry[]): CodexSpeed | null {
	if (!supportsCodexSpeed(provider)) return null;
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry?.type === "custom" && entry.customType === CODEX_SPEED_ENTRY && isCodexSpeed(entry.data)) return entry.data;
	}
	return "normal";
}

export function setCodexSpeed(session: Pick<WorkspaceSession, "model" | "sessionManager" | "appendEntry">, speed: CodexSpeed): void {
	const current = getCodexSpeed(session.model?.provider, session.sessionManager.getBranch());
	if (current === null) throw new Error("Codex speed requires openai or openai-codex.");
	if (current !== speed) session.appendEntry(CODEX_SPEED_ENTRY, speed);
}

export function speedPayload(source: unknown, provider: string | undefined, branch: readonly SessionEntry[]) {
	const speed = getCodexSpeed(provider, branch);
	if (speed === null) return;
	if (typeof source !== "object" || source === null || Array.isArray(source)) {
		throw new Error("Invalid OpenAI request payload.");
	}
	const payload: Record<string, unknown> = { ...source };
	// Codex 省略档位表示普通速度，API 显式覆盖项目的默认档位。
	if (speed === "normal" && provider === "openai-codex") delete payload.service_tier;
	else payload.service_tier = speed === "normal" ? "default" : speed === "fast" ? "priority" : "ultrafast";
	return payload;
}
