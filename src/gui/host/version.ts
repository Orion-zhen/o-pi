import manifest from "../../../package.json" with { type: "json" };
import { isRecord } from "../../harness/platform/record.ts";

export async function checkVersion(signal: AbortSignal): Promise<string | null> {
	if (process.env.PI_OFFLINE !== undefined || process.env.PI_SKIP_VERSION_CHECK !== undefined) return null;
	try {
		const response = await fetch("https://raw.githubusercontent.com/Orion-zhen/o-pi/HEAD/package.json", {
			signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
		});
		if (!response.ok) return null;
		const data: unknown = await response.json();
		const version = isRecord(data) && data.version;
		return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) && version.localeCompare(manifest.version, "en", { numeric: true }) > 0 ? version : null;
	} catch {
		return null;
	}
}
