import { WorkspaceSettings } from "../../harness/runtime/settings.ts";
import { PI_BASELINE_VERSION as VERSION } from "../../harness/model-services/version.ts";
import type { GuiChangelog } from "../shared/protocol/queries.ts";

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
		if (lastVersion === VERSION) return null;
		const reservation = this.pending = { owner, settings };
		try {
			const { getChangelogPath, getNewEntries, normalizeChangelogLinks, parseChangelog } = await import("../../../node_modules/@earendil-works/pi-coding-agent/dist/utils/changelog.js");
			if (this.pending !== reservation) return null;
			const entries = getNewEntries(parseChangelog(getChangelogPath()), lastVersion);
			if (entries?.length) return { version: VERSION, markdown: entries.map(entry => normalizeChangelogLinks(entry.content, entry)).join("\n\n") };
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
