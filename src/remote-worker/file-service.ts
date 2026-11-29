import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { lspReport } from "../harness/lsp/report.ts";
import { LspManager } from "../harness/lsp/manager/manager.ts";
import type { LspConfigResult } from "../harness/lsp/types.ts";
import { applyRemoteProjectConfig } from "../harness/file-tools/config.ts";
import { isFailed } from "../harness/file-tools/shared/result.ts";
import { WorkspaceFileTools } from "../harness/file-tools/pi/local-tools.ts";
import type { FileContext, FileOperation, FileServiceRequest } from "./protocol.ts";
import type { TrackLspGroup } from "../harness/lsp/protocol/transport.ts";
import { stopProcessGroup } from "./process-group.ts";

class FileService {
	private readonly lsp: LspManager;
	private readonly host: WorkspaceFileTools;

	constructor(private readonly cwd: string, private config: LspConfigResult, trackGroup: TrackLspGroup) {
		this.lsp = new LspManager({ config: async () => this.config, trackGroup });
		this.host = new WorkspaceFileTools(this.lsp);
	}

	dispose() { this.host.dispose(); }

	close() {
		this.dispose();
		return this.lsp.reload();
	}

	private async options(context: FileContext, signal: AbortSignal) {
		const config = await applyRemoteProjectConfig(context.config, this.cwd, context.trustedRemote);
		return isFailed(config) ? config : { cwd: this.cwd, sessionId: context.sessionId, config, signal };
	}

	async handle(request: FileOperation, signal: AbortSignal, update: (value: unknown) => Promise<void>) {
		switch (request[0]) {
			case "call": {
				const [, call, context, pathAccess, mutation] = request;
				const options = await this.options(context, signal);
				if (isFailed(options)) return options;
				let sending = Promise.resolve();
				try {
					return await this.host.execute(call, { ...options, pathAccess }, mutation === null ? undefined : {
						id: mutation.id, onUpdate: mutation.live ? details => { sending = sending.then(() => update(details)); } : undefined,
					});
				} finally { await sending; }
			}
			case "observations": return this.host.sessionObservations(request[1]);
			case "restore": this.host.restoreSession(request[1], request[2]); break;
			case "begin-mutation": {
				if (!this.host.mayTrackMutation(request[2].sessionId)) return false;
				const options = await this.options(request[2], signal);
				return !isFailed(options) && this.host.beginMutation(request[1], options);
			}
			case "end-mutation": await this.host.endMutation(request[1], request[2]); break;
			case "batch": this.host.batches.capture(request[1]); break;
			case "started": this.host.batches.started(request[1]); break;
			case "ended": this.host.batches.ended(request[1]); break;
			case "lsp-report": return lspReport(this.lsp, this.cwd, request[1]);
			case "lsp-reload": this.config = request[1]; await this.lsp.reload(); break;
			default: throw new Error("Unknown file service request");
		}
		return null;
	}
}

export function workspaceFiles(root: string) {
	let service: FileService | "closing" | undefined;
	const languageServers = new Set<ChildProcessWithoutNullStreams>();
	const trackGroup: TrackLspGroup = child => {
		languageServers.add(child);
		child.once("exit", () => {
			languageServers.delete(child);
			stopProcessGroup(child);
		});
	};
	return {
		async handle(request: FileServiceRequest, signal: AbortSignal, update: (value: unknown) => Promise<void>) {
			if (service === "closing") throw new Error("File service is closing");
			if (request[0] === "open") {
				if (service) throw new Error("File service is already open");
				service = new FileService(root, request[1], trackGroup);
				return null;
			}
			if (!service) throw new Error("File service is not open");
			if (request[0] !== "close") return service.handle(request, signal, update);
			const closing = service;
			service = "closing";
			try { await closing.close(); }
			finally { service = undefined; }
			return null;
		},
		dispose() {
			if (service !== "closing") service?.dispose();
			for (const child of languageServers) stopProcessGroup(child);
		},
	};
}
