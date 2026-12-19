import type { SessionSnapshot } from "../protocol/session-snapshot.ts";

export function canResumeSession({ canResume, canSubmit, canChangeSession }: Pick<SessionSnapshot, "canResume" | "canSubmit" | "canChangeSession">) {
	return canResume && canSubmit && canChangeSession;
}

export function interruptAction({ streaming, pausing, compacting }: Pick<SessionSnapshot, "streaming" | "pausing" | "compacting">): "pause" | "abort" {
	return streaming && !pausing && !compacting ? "pause" : "abort";
}
