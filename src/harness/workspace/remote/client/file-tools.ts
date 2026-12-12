import type { LspConfigResult } from "../../lsp/types.ts";
import type { LspQuery, LspReport } from "../../lsp/report.ts";
import { isRecord } from "../../../platform/record.ts";
import type { ObservationEntry } from "../../../tools/files/runtime/observation-store.ts";
import { parseObservations } from "../../../tools/files/runtime/session-observation-state.ts";
import { fileToolsClosed, operationAborted } from "../../../tools/files/shared/result.ts";
import { isMutationProgress, type MutationProgressCallback } from "../../../tools/files/workspace/mutation/progress.ts";
import type { FileMutation } from "../../../tools/files/workspace/local-tools.ts";
import type { FileCall } from "../../../tools/files/workspace/calls.ts";
import type { FilesystemPathAccess } from "../../filesystem/contracts/access.ts";
import type { FileToolsHostOpenOptions } from "../../../tools/files/runtime/host.ts";
import type { FileControlOperation, FileJsonOperation } from "../protocol.ts";
import { fileResult } from "./file-results.ts";
import type { RemoteSession } from "./session.ts";

export class RemoteFileTools {
	private opening?: Promise<unknown>;
	private closing?: Promise<void>;
	private readonly batchIds = new Set<string>();
	private readonly mutations = new Set<string>();
	constructor(private readonly session: RemoteSession, private readonly loadLsp: () => Promise<LspConfigResult>) {}

	private async readJson(request: FileJsonOperation, signal?: AbortSignal, update?: MutationProgressCallback): Promise<unknown> {
		const onUpdate = update && ((bytes: Buffer) => {
			const details: unknown = JSON.parse(bytes.toString());
			if (!isMutationProgress(details)) throw new Error("Invalid remote mutation progress");
			update(details);
		});
		const { bytes } = await this.session.collect(["files", request], 256 * 1024 * 1024, signal, onUpdate);
		return JSON.parse(bytes.toString());
	}
	private open() {
		if (this.closing) return;
		return this.opening ??= this.loadLsp().then(config => this.session.request(["files", ["open", config]]));
	}
	private assertActive() {
		if (this.closing) throw new Error("File service is closed");
	}
	private async control(request: FileControlOperation, signal?: AbortSignal) {
		if (request[0] === "batch" || request[0] === "restore") await this.open();
		else await this.opening;
		this.assertActive();
		return this.session.request(["files", request], undefined, signal);
	}
	async execute<C extends FileCall>(call: C, { config, sessionId, pathAccess, signal }: Pick<FileToolsHostOpenOptions, "config" | "sessionId" | "signal"> & { pathAccess: FilesystemPathAccess }, mutation?: FileMutation) {
		const context = { config, sessionId };
		if (signal?.aborted) return operationAborted();
		await this.open();
		if (this.closing) return fileToolsClosed();
		if (signal?.aborted) return operationAborted();
		const progress = mutation ? { id: mutation.id, live: !!mutation.onUpdate } : null;
		return fileResult<C[0]>(call[0], await this.readJson(["call", call, context, pathAccess, progress], signal, mutation?.onUpdate));
	}
	mayTrackMutation() { return this.opening !== undefined && this.closing === undefined; }
	async beginMutation(id: string, { config, sessionId, signal }: FileToolsHostOpenOptions) {
		const opened = await this.control(["begin-mutation", id, { config, sessionId }], signal);
		if (typeof opened !== "boolean") throw new Error("Invalid remote mutation window");
		if (opened) this.mutations.add(id);
		return opened;
	}
	async endMutation(id: string, finished: boolean) {
		if (this.mutations.delete(id)) await this.control(["end-mutation", id, finished]);
	}
	async sessionObservations(session: string) {
		if (!this.opening) return [];
		await this.opening;
		this.assertActive();
		const observations = parseObservations(await this.readJson(["observations", session]));
		if (!observations) throw new Error("Invalid remote observations");
		return observations;
	}
	async restoreSession(session: string, entries: readonly ObservationEntry[]) { await this.control(["restore", session, entries]); }
	readonly batches = {
		capture: async (ids: string[]) => {
			for (const id of ids) this.batchIds.add(id);
			await this.control(["batch", ids]);
		},
		started: async (id: string) => { if (this.batchIds.has(id)) await this.control(["started", id]); },
		ended: async (id: string) => { if (this.batchIds.delete(id)) await this.control(["ended", id]); },
	};
	async report(_root: string, query: LspQuery): Promise<LspReport> {
		await this.open();
		this.assertActive();
		const value = await this.readJson(["lsp-report", query]);
		if (!isRecord(value) || typeof value.text !== "string" || (value.level !== "info" && value.level !== "error")) throw new Error("Invalid remote LSP report");
		return { text: value.text, level: value.level };
	}
	async reload() {
		if (!this.opening) return;
		await this.control(["lsp-reload", await this.loadLsp()]);
	}
	dispose() { return this.closing ??= this.close(); }
	private async close() {
		if (!this.opening || this.session.disconnected()) return;
		await this.opening;
		await this.session.request(["files", ["close"]]);
	}
}
