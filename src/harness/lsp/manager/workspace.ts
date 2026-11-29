import { homedir } from "node:os";
import path from "node:path";
import { resolveNativeInputPath } from "../../filesystem/kernel/access-policy.ts";
import { LspClient } from "../client/client.ts";
import type { TrackLspGroup } from "../protocol/transport.ts";
import { LspServerRegistry } from "../config/registry.ts";
import { diagnosticSourceKey, DiagnosticsLedger } from "../diagnostics/ledger.ts";
import { workspaceRelativePath } from "../protocol/uri.ts";
import type { LoadedLspConfig, LspConfig, LspFileRoute, LspServerConfig, LspStatus } from "../types.ts";

/** 同一工作区的配置、文件路由和客户端，只在 reload 时整体替换。 */
export class LspWorkspace {
	readonly config: LspConfig;
	readonly enabled: boolean;
	private readonly registry: LspServerRegistry;
	private readonly clients = new Map<string, LspClient>();
	private lastError: string | undefined;

	constructor(
		readonly root: string,
		private readonly loaded: LoadedLspConfig,
		private readonly diagnostics: DiagnosticsLedger,
		private readonly trackGroup?: TrackLspGroup,
	) {
		this.config = loaded.config;
		this.enabled = this.config.enabled && !this.config.exclude_paths.some(input => resolveNativeInputPath(root, input, homedir(), path) === root);
		this.registry = new LspServerRegistry(this.config.servers);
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
			this.recordError(error);
			return undefined;
		}
	}

	serversForPaths(paths: Iterable<string>): readonly LspServerConfig[] {
		try {
			return this.registry.forPaths(paths);
		} catch (error) {
			this.recordError(error);
			return [];
		}
	}

	sourceForFile(filePath: string): string | undefined {
		const route = this.routeForFile(filePath);
		return route === undefined ? undefined : diagnosticSourceKey(this.root, route.server.id);
	}

	startedClients(): readonly LspClient[] {
		return [...this.clients.values()];
	}

	async client(server: LspServerConfig): Promise<LspClient | undefined> {
		let client = this.clients.get(server.id);
		if (client === undefined) {
			client = new LspClient(this.root, server, this.config, this.diagnostics, (message) => this.recordError(message), this.trackGroup);
			this.clients.set(server.id, client);
		}
		return await client.ensureReady() ? client : undefined;
	}

	async shutdown(): Promise<void> {
		await Promise.allSettled(this.startedClients().map((client) => client.shutdown()));
	}

	private recordError(error: unknown): void {
		this.lastError = error instanceof Error ? error.message : String(error);
	}
}
