import { homedir } from "node:os";
import path from "node:path";
import { resolveNativeInputPath } from "../../filesystem/kernel/access-policy.ts";
import { LspClient } from "../client/client.ts";
import type { TrackLspGroup } from "../protocol/transport.ts";
import { LspServerRegistry } from "../config/registry.ts";
import { AmbiguousLspRoute } from "../config/routing.ts";
import { finishBatch } from "../file-operations.ts";
import { DiagnosticsLedger } from "../diagnostics/ledger.ts";
import { workspaceRelativePath } from "../protocol/uri.ts";
import type { LoadedLspConfig, LspConfig, LspFileRoute, LspServerConfig, LspStatus } from "../types.ts";

/** 同一工作区的配置、文件路由和客户端，只在 reload 时整体替换。 */
export class LspWorkspace {
	readonly diagnostics: DiagnosticsLedger;
	readonly config: LspConfig;
	readonly enabled: boolean;
	private readonly registry: LspServerRegistry;
	private readonly clients = new Map<string, LspClient>();
	private lastError: string | undefined;

	constructor(
		readonly root: string,
		private readonly loaded: LoadedLspConfig,
		private readonly trackGroup?: TrackLspGroup,
	) {
		this.config = loaded.config;
		this.diagnostics = new DiagnosticsLedger(root, this.config.diagnostics);
		this.enabled = this.config.enabled && !this.config.exclude_paths.some(input => resolveNativeInputPath(root, input, homedir(), path) === root);
		this.registry = new LspServerRegistry(loaded);
	}

	status(): LspStatus {
		return {
			enabled: this.enabled,
			config_path: this.loaded.path,
			...(this.lastError === undefined ? {} : { last_error: this.lastError }),
			servers: this.startedClients().map((client) => client.status()),
		};
	}

	routeForFile(filePath: string): LspFileRoute | undefined {
		const relative = workspaceRelativePath(this.root, filePath);
		return relative === undefined ? undefined : this.route(relative);
	}

	route(relativePath: string): LspFileRoute | undefined {
		try {
			return this.registry.route(relativePath);
		} catch (error) {
			if (!(error instanceof AmbiguousLspRoute)) throw error;
			this.lastError = error.message;
			return undefined;
		}
	}

	serversForPaths(paths: Iterable<string>): readonly LspServerConfig[] {
		const selected = new Set<LspServerConfig>();
		for (const filePath of paths) {
			const route = this.route(filePath);
			if (route) selected.add(route.server);
		}
		return this.config.servers.filter(server => selected.has(server));
	}

	startedClients(): readonly LspClient[] {
		return [...this.clients.values()];
	}

	client(server: LspServerConfig): LspClient {
		let client = this.clients.get(server.id);
		if (client === undefined) {
			client = new LspClient(this.root, server, this.config, this.diagnostics, message => { this.lastError = message; }, this.trackGroup);
			this.clients.set(server.id, client);
		}
		return client;
	}

	async shutdown(): Promise<void> {
		await finishBatch(this.startedClients().map((client) => client.shutdown()));
	}
}
