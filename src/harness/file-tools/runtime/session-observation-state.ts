import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import type { ObservationEntry } from "./observation-store.ts";

export const FILE_TOOLS_OBSERVATION_STATE = "o-pi.file-tools.observations.v1";

/** 损坏的持久化条目不覆盖分支上较早的有效观测。 */
export function readPersistedObservations(entries: readonly SessionEntry[], key: string) {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry?.type !== "custom" || entry.customType !== key || !isRecord(entry.data)) continue;
		const observations = parseObservations(entry.data.observations);
		if (observations) return observations;
	}
}

export function parseObservations(value: unknown): ObservationEntry[] | undefined {
	if (!Array.isArray(value)) return;
	const observations: ObservationEntry[] = [];
	for (const item of value) {
		if (!isRecord(item)) return;
		const { canonicalPath, version } = item;
		if (typeof canonicalPath !== "string" || canonicalPath.length === 0 || !isRecord(version)) return;
		const { hash, sizeBytes } = version;
		if (typeof hash !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(hash) ||
			typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) return;
		observations.push({ canonicalPath, version: { hash, sizeBytes } });
	}
	return observations;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
