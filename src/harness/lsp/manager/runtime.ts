import path from "node:path";
import type { TrackLspGroup } from "../protocol/transport.ts";

import { loadLspConfigResult } from "../config/loader.ts";
import { DiagnosticsLedger } from "../diagnostics/ledger.ts";
import type { LspConfigFailure, LspConfigResult, LspStatus } from "../types.ts";
import { LspWorkspace } from "./workspace.ts";

export interface LspSite {
	readonly config: (root: string) => Promise<LspConfigResult>;
	readonly trackGroup?: TrackLspGroup;
}

type WorkspaceLoad = LspWorkspace | LspConfigFailure;

/** 进程内共享工作区，reload 阻止新操作并等待活动操作结束。 */
export class LspManagerRuntime {
	constructor(private readonly site: LspSite = { config: loadLspConfigResult }) {}
	private readonly workspaces = new Map<string, Promise<WorkspaceLoad>>();
	private reloadPromise: Promise<void> | undefined;
	private activeClientOperations = 0;
	private clientDrainResolve: (() => void) | undefined;
	readonly diagnostics = new DiagnosticsLedger();

	async status(root: string): Promise<LspStatus> {
		const loaded = await this.loadWorkspace(root);
		return "error" in loaded ? {
			enabled: false,
			config_path: loaded.path,
			last_error: loaded.error,
			servers: [],
		} : loaded.status();
	}

	async workspace(root: string): Promise<LspWorkspace | undefined> {
		const loaded = await this.loadWorkspace(root);
		return "enabled" in loaded && loaded.enabled ? loaded : undefined;
	}

	reload(): Promise<void> {
		return this.reloadPromise ??= this.performReload().finally(() => { this.reloadPromise = undefined; });
	}

	async withClientOperation<T>(operation: () => Promise<T>): Promise<T> {
		while (this.reloadPromise) await this.reloadPromise;
		this.activeClientOperations += 1;
		try {
			return await operation();
		} finally {
			this.activeClientOperations -= 1;
			if (this.activeClientOperations === 0) {
				this.clientDrainResolve?.();
				this.clientDrainResolve = undefined;
			}
		}
	}

	private loadWorkspace(root: string): Promise<WorkspaceLoad> {
		const normalizedRoot = path.resolve(root);
		let pending = this.workspaces.get(normalizedRoot);
		if (pending === undefined) {
			pending = this.site.config(normalizedRoot).then(loaded => "error" in loaded
				? loaded : new LspWorkspace(normalizedRoot, loaded, this.diagnostics, this.site.trackGroup));
			this.workspaces.set(normalizedRoot, pending);
		}
		return pending;
	}

	private async performReload(): Promise<void> {
		if (this.activeClientOperations > 0) {
			await new Promise<void>((resolve) => { this.clientDrainResolve = resolve; });
		}
		await Promise.all([...this.workspaces.values()].map(async (pending) => {
			const loaded = await pending;
			if (!("error" in loaded)) await loaded.shutdown();
		}));
		this.workspaces.clear();
		this.diagnostics.clear();
	}
}
