import { readFile } from "node:fs/promises";
import { guiAssetPath } from "../platform/installation.ts";
import { isRecord } from "../platform/record.ts";

export async function piUpdateNotice(signal: AbortSignal): Promise<string | undefined> {
	if (process.env.PI_OFFLINE !== undefined) return;
	try {
		const sdk: { name: string; version: string } = JSON.parse(await readFile(guiAssetPath("pi-sdk.json"), { encoding: "utf8", signal }));
		const response = await fetch(`https://registry.npmjs.org/${sdk.name.replace("/", "%2f")}/latest`, {
			signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
		});
		if (!response.ok) return;
		const data: unknown = await response.json();
		if (!isRecord(data) || typeof data.version !== "string") return;
		const latest = data.version;
		if (!/^\d+\.\d+\.\d+$/.test(latest) || latest.localeCompare(sdk.version, "en", { numeric: true }) <= 0) return;
		return `Pi SDK 有新版本：${latest}`;
	} catch {
		// 启动检查失败或取消时静默跳过。
		return;
	}
}
