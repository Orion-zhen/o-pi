import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { Check } from "typebox/value";
import { lspReport } from "../harness/lsp/report.ts";
import { LspManager } from "../harness/lsp/manager/manager.ts";
import type { LspConfigResult } from "../harness/lsp/types.ts";
import { editParameters } from "../harness/file-tools/edit/schema.ts";
import { fail } from "../harness/file-tools/shared/result.ts";
import { WorkspaceFileTools } from "../harness/file-tools/pi/local-tools.ts";
import type { FileContext, FileOperation, FileServiceRequest } from "../harness/remote-workspaces/protocol.ts";
import type { TrackLspGroup } from "../harness/lsp/protocol/transport.ts";
import { stopProcessGroup } from "./process-group.ts";
import type { Reply } from "./stdio.ts";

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

	private options(context: FileContext, signal: AbortSignal) {
		return { cwd: this.cwd, ...context, signal };
	}

	async handle(request: FileOperation, signal: AbortSignal, { json, update }: Reply): Promise<boolean | void> {
		switch (request[0]) {
			case "call": {
				const [, call, context, pathAccess, mutation] = request;
				if (call[0] === "edit" && !Check(editParameters, call[1])) {
					return json(fail("INVALID_OPERATION", "Invalid edit arguments."));
				}
				const options = this.options(context, signal);
				const invocation = { ...options, pathAccess };
				if (!mutation?.live) {
					return json(await this.host.execute(call, invocation, mutation ? { id: mutation.id, onUpdate: undefined } : undefined));
				}
				let sending = Promise.resolve();
				const result = await this.host.execute(call, invocation, {
					id: mutation.id, onUpdate(details) { sending = sending.then(() => json(details)).then(update); },
				}).finally(() => sending);
				return json(result);
			}
			case "observations": return json(this.host.sessionObservations(request[1]));
			case "restore": this.host.restoreSession(request[1], request[2]); break;
			case "begin-mutation": {
				if (!this.host.mayTrackMutation(request[2].sessionId)) return false;
				return this.host.beginMutation(request[1], this.options(request[2], signal));
			}
			case "end-mutation": await this.host.endMutation(request[1], request[2]); break;
			case "batch": this.host.batches.capture(request[1]); break;
			case "started": this.host.batches.started(request[1]); break;
			case "ended": this.host.batches.ended(request[1]); break;
			case "lsp-report": return json(await lspReport(this.lsp, this.cwd, request[1]));
			case "lsp-reload": this.config = request[1]; await this.lsp.reload(); break;
			default: throw new Error("Unknown file service request");
		}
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
		async handle(request: FileServiceRequest, signal: AbortSignal, reply: Reply) {
			if (service === "closing") throw new Error("File service is closing");
			if (request[0] === "open") {
				if (service) throw new Error("File service is already open");
				service = new FileService(root, request[1], trackGroup);
				return;
			}
			if (!service) throw new Error("File service is not open");
			if (request[0] !== "close") return service.handle(request, signal, reply);
			const closing = service;
			service = "closing";
			try { await closing.close(); }
			finally { service = undefined; }
		},
		dispose() {
			if (service !== "closing") service?.dispose();
			for (const child of languageServers) stopProcessGroup(child);
		},
	};
}
