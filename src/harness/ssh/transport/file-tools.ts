import type { LspConfigResult } from "../../lsp/types.ts";
import type { LspQuery, LspReport } from "../../lsp/report.ts";
import { isPlainRecord } from "../../file-tools/pi/guards.ts";
import type { ObservationEntry } from "../../file-tools/runtime/observation-store.ts";
import { parseObservations } from "../../file-tools/runtime/session-observation-state.ts";
import { fileToolsClosed, operationAborted } from "../../file-tools/shared/result.ts";
import { isMutationProgress, type MutationProgressCallback } from "../../file-tools/pi/progress.ts";
import type { FileMutation } from "../../file-tools/pi/local-tools.ts";
import type { FileCall } from "../../file-tools/pi/calls.ts";
import type { FilesystemPathAccess } from "../../filesystem/contracts/access.ts";
import type { FileToolsHostOpenOptions } from "../../file-tools/runtime/host.ts";
import type { FileControlOperation, FileJsonOperation } from "../../../remote-worker/protocol.ts";
import { fileResult } from "./file-results.ts";
import type { SshSession } from "./session.ts";

export class RemoteFileTools {
	private opening?: Promise<unknown>;
	private closing?: Promise<void>;
	private readonly batchIds = new Set<string>();
	private readonly mutations = new Set<string>();
	constructor(private readonly session: SshSession, private readonly loadLsp: () => Promise<LspConfigResult>) {}

	private async readJson(request: FileJsonOperation, signal?: AbortSignal, update?: MutationProgressCallback): Promise<unknown> {
		const onUpdate = update && ((bytes: Buffer) => {
			const details: unknown = JSON.parse(bytes.toString());
			if (!isMutationProgress(details)) throw new Error("Invalid remote mutation progress");
			update(details);
		});
		const { bytes } = await this.session.collect(["files", request], 256 * 1024 * 1024, signal, onUpdate);
		return JSON.parse(bytes.toString());
	}
	private async withOpen<T>(run: () => Promise<T>, closed: () => T = () => { throw new Error("File service is closed"); }): Promise<T> {
		if (this.closing) return closed();
		await (this.opening ??= this.loadLsp().then(config => this.session.request(["files", ["open", config]])));
		return this.closing ? closed() : run();
	}
	private run(request: FileControlOperation, signal?: AbortSignal) {
		return this.withOpen(() => this.session.request(["files", request], undefined, signal));
	}
	async execute<C extends FileCall>(call: C, { config, sessionId, pathAccess, signal }: Pick<FileToolsHostOpenOptions, "config" | "sessionId" | "signal"> & { pathAccess: FilesystemPathAccess }, mutation?: FileMutation) {
		const context = { config, sessionId };
		if (signal?.aborted) return operationAborted();
		return this.withOpen(async () => {
			if (signal?.aborted) return operationAborted();
			const progress = mutation ? { id: mutation.id, live: !!mutation.onUpdate } : null;
			return fileResult<C[0]>(call[0], await this.readJson(["call", call, context, pathAccess, progress], signal, mutation?.onUpdate));
		}, fileToolsClosed);
	}
	mayTrackMutation() { return this.opening !== undefined && this.closing === undefined; }
	async beginMutation(id: string, { config, sessionId, signal }: FileToolsHostOpenOptions) {
		const opened = await this.run(["begin-mutation", id, { config, sessionId }], signal);
		if (typeof opened !== "boolean") throw new Error("Invalid remote mutation window");
		if (opened) this.mutations.add(id);
		return opened;
	}
	async endMutation(id: string, finished: boolean) {
		if (this.mutations.delete(id)) await this.run(["end-mutation", id, finished]);
	}
	async sessionObservations(session: string) {
		if (!this.opening) return [];
		const observations = parseObservations(await this.withOpen(() => this.readJson(["observations", session])));
		if (!observations) throw new Error("Invalid remote observations");
		return observations;
	}
	async restoreSession(session: string, entries: readonly ObservationEntry[]) { await this.run(["restore", session, entries]); }
	readonly batches = {
		capture: async (ids: string[]) => {
			for (const id of ids) this.batchIds.add(id);
			await this.run(["batch", ids]);
		},
		started: async (id: string) => { if (this.batchIds.has(id)) await this.run(["started", id]); },
		ended: async (id: string) => { if (this.batchIds.delete(id)) await this.run(["ended", id]); },
	};
	async report(_root: string, query: LspQuery): Promise<LspReport> {
		const value = await this.withOpen(() => this.readJson(["lsp-report", query]));
		if (!isPlainRecord(value) || typeof value.text !== "string" || (value.level !== "info" && value.level !== "error")) throw new Error("Invalid remote LSP report");
		return { text: value.text, level: value.level };
	}
	async reload() { if (this.opening) await this.run(["lsp-reload", await this.loadLsp()]); }
	dispose() { return this.closing ??= this.close(); }
	private async close() {
		if (!this.opening || this.session.disconnected()) return;
		await this.opening;
		await this.session.request(["files", ["close"]]);
	}
}
