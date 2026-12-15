import type { SessionSnapshot } from "../protocol/session-snapshot.ts";

export function canResumeSession({ canResume, canSubmit, canChangeSession }: SessionSnapshot) {
	return canResume && canSubmit && canChangeSession;
}

export function interruptAction({ streaming, pausing, compacting }: SessionSnapshot): "pause" | "abort" {
	return streaming && !pausing && !compacting ? "pause" : "abort";
}
