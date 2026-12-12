import { WorkspaceSettings } from "../../harness/runtime/settings.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import manifest from "../../../package.json" with { type: "json" };
import { isRecord } from "../../harness/config/values.ts";
import { installationRoot } from "../../harness/runtime/paths.ts";
import type { GuiChangelog } from "../shared/protocol/queries.ts";

const VERSION = manifest.version;
const versions = new Intl.Collator("en", { numeric: true });

export async function checkVersion(signal: AbortSignal): Promise<string | null> {
	if (process.env.PI_OFFLINE !== undefined || process.env.PI_SKIP_VERSION_CHECK !== undefined) return null;
	try {
		const response = await fetch("https://raw.githubusercontent.com/Orion-zhen/o-pi/HEAD/package.json", {
			signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
		});
		if (!response.ok) return null;
		const data: unknown = await response.json();
		const version = isRecord(data) && data.version;
		return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) && versions.compare(version, VERSION) > 0 ? version : null;
	} catch {
		// 无法联网检查版本时仍可查看本地更新日志。
		return null;
	}
}

export function newChangelogEntries(text: string, lastVersion: string): string {
	return text.split(/(?=^## \[)/m).filter(entry => {
		const version = /^## \[(\d+\.\d+\.\d+)\]/.exec(entry)?.[1];
		return version && versions.compare(version, lastVersion) > 0 && versions.compare(version, VERSION) <= 0;
	}).map(entry => entry.trim()).join("\n\n").replace(/\]\((?:\.\/)?docs\//g, "](https://github.com/Orion-zhen/o-pi/blob/HEAD/docs/");
}

/** 待展示日志由一个连接持有，断开或切换会话时归还，实际展示后才记为已读。 */
export class StartupChangelog {
	private pending: { owner: string; settings: WorkspaceSettings } | undefined;

	async read(owner: string, cwd: string): Promise<GuiChangelog | null> {
		if (this.pending) return null;
		const settings = new WorkspaceSettings(cwd, false);
		checkSettings(settings);
		const lastVersion = settings.getLastChangelogVersion();
		if (!lastVersion) {
			await markSeen(settings);
			return null;
		}
		if (versions.compare(lastVersion, VERSION) >= 0) return null;
		const reservation = this.pending = { owner, settings };
		try {
			const text = await readFile(join(installationRoot(), "CHANGELOG.md"), "utf8");
			if (this.pending !== reservation) return null;
			const markdown = newChangelogEntries(text, lastVersion);
			if (markdown) return { version: VERSION, markdown };
			this.pending = undefined;
			return null;
		} catch (error) {
			if (this.pending === reservation) this.pending = undefined;
			throw error;
		}
	}

	async finish(owner: string, shown: boolean): Promise<void> {
		const pending = this.pending;
		if (pending?.owner !== owner) return;
		try { if (shown) await markSeen(pending.settings); }
		finally { if (this.pending === pending) this.pending = undefined; }
	}

	release(owner: string): void {
		if (this.pending?.owner === owner) this.pending = undefined;
	}
}

function checkSettings(settings: WorkspaceSettings): void {
	const errors = settings.drainErrors();
	if (errors.length) throw new AggregateError(errors.map(({ error }) => error), "无法读写更新日志的已读版本。");
}

async function markSeen(settings: WorkspaceSettings): Promise<void> {
	settings.setLastChangelogVersion(VERSION);
	await settings.flush();
	checkSettings(settings);
}
