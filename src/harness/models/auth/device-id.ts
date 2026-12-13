import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { getAgentDir } from "../../platform/storage/agent-paths.ts";
import { readConfigTextSync, withConfigFileLock, writeConfigFileSync } from "../../workspace/config/file.ts";

export function getOrCreateDeviceId() {
	const file = join(getAgentDir(), "state", "device-id");
	return withConfigFileLock(file, 0o700, () => {
		const existing = readConfigTextSync(file);
		if (existing) return existing.trim();
		const id = randomUUID();
		writeConfigFileSync(file, id);
		return id;
	});
}
