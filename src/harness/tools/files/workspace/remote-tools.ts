import type { LspConfigResult } from "../../../workspace/lsp/types.ts";
import type { LspQuery, LspReport } from "../../../workspace/lsp/report.ts";
import { isRecord } from "../../../platform/record.ts";
import type { ObservationEntry } from "../runtime/observation-store.ts";
import { parseObservations } from "../runtime/session-observation-state.ts";
import { fileToolsClosed, operationAborted } from "../shared/result.ts";
import { isMutationProgress, type MutationProgressCallback } from "./mutation/progress.ts";
import type { FileMutation } from "./local-tools.ts";
import { fileResult, type FileCall } from "./calls.ts";
import type { FilesystemPathAccess } from "../../../workspace/filesystem/contracts/access.ts";
import type { FileToolsHostOpenOptions } from "../runtime/host.ts";
import type { FileControlOperation, FileJsonOperation } from "../../../workspace/remote/protocol.ts";
import type { RemoteSession } from "../../../workspace/remote/client/session.ts";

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
	async execute<C extends FileCall>(call: C, { config, pathAccess, signal }: Pick<FileToolsHostOpenOptions, "config" | "signal"> & { pathAccess: FilesystemPathAccess }, mutation?: FileMutation) {
		if (signal?.aborted) return operationAborted();
		await this.open();
		if (this.closing) return fileToolsClosed();
		if (signal?.aborted) return operationAborted();
		const progress = mutation ? { id: mutation.id, live: !!mutation.onUpdate } : null;
		const result = fileResult<C[0]>(call[0], await this.readJson(["call", call, config, pathAccess, progress], signal, mutation?.onUpdate));
		// worker 返回结果前已结算批次。未执行或请求异常时仍由工具结束事件补结算。
		if (mutation) this.batchIds.delete(mutation.id);
		return result;
	}
	mayTrackMutation() { return this.opening !== undefined && this.closing === undefined; }
	async beginMutation(id: string, { config, signal }: FileToolsHostOpenOptions) {
		const opened = await this.control(["begin-mutation", id, config], signal);
		if (typeof opened !== "boolean") throw new Error("Invalid remote mutation window");
		if (opened) this.mutations.add(id);
		return opened;
	}
	async endMutation(id: string, finished: boolean) {
		if (this.mutations.delete(id)) await this.control(["end-mutation", id, finished]);
	}
	async sessionObservations() {
		if (!this.opening) return [];
		await this.opening;
		this.assertActive();
		const observations = parseObservations(await this.readJson(["observations"]));
		if (!observations) throw new Error("Invalid remote observations");
		return observations;
	}
	async restoreSession(entries: readonly ObservationEntry[]) { await this.control(["restore", entries]); }
	readonly batches = {
		capture: async (ids: string[]) => {
			await this.control(["batch", ids]);
			for (const id of ids) this.batchIds.add(id);
		},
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
