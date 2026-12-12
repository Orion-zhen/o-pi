import type { UtilityProcess } from "electron";
import type { DesktopDiagnostics } from "../diagnostics/recorder.ts";
import type { FileResource } from "../../harness/runtime/host/workspace/file-resource.ts";
import type { BackendCall, BackendCommand, BackendControl, BackendMessage, BackendRequest } from "./contract.ts";

export class BackendClient {
	private nextId = 0;
	private readonly pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
	private exited = false;
	stopping = false;

	constructor(private readonly child: UtilityProcess, private readonly diagnostics: DesktopDiagnostics) {
		child.on("message", (message: BackendMessage) => {
			switch (message.kind) {
				case "requestReceived": this.diagnostics.backend(String(message.id), message.at); return;
				case "userAvailable": this.diagnostics.user(message.sessionId, message.userTimestamp, message.at); return;
				case "result": this.pending.get(message.id)?.resolve(message.value); return;
				case "error": this.pending.get(message.id)?.reject(new Error(message.message)); return;
			}
		});
		child.once("exit", (code) => {
			this.exited = true;
			for (const task of this.pending.values()) task.reject(new Error(`SDK 后端已退出 (${code})`));
			this.pending.clear();
		});
	}

	request(request: Extract<BackendCall, { kind: "resourceBlock" }> & { signal: AbortSignal }): Promise<Uint8Array>;
	request(request: { kind: "resource"; token: string; signal: AbortSignal }): Promise<FileResource | null>;
	request(request: { kind: "activeSessions" }): Promise<number>;
	request(request: { kind: "action" | "query"; value: unknown }, submittedAt?: number): Promise<unknown>;
	async request({ signal, ...request }: BackendCall & { signal?: AbortSignal }, submittedAt?: number): Promise<unknown> {
		if (this.exited || this.stopping) throw new Error("SDK 后端不可用。");
		const id = this.nextId++;
		const traced = request.kind === "action" && this.diagnostics.request(String(id), request.value, submittedAt);
		signal?.throwIfAborted();
		const abort = () => this.send({ kind: "cancelResource", id });
		signal?.addEventListener("abort", abort, { once: true });
		let failed = true;
		try {
			const result = await new Promise<unknown>((resolve, reject) => {
				this.pending.set(id, { resolve, reject });
				this.child.postMessage({ ...request, id, traced } satisfies BackendRequest);
			});
			failed = false;
			return result;
		} finally {
			if (traced) this.diagnostics.result(String(id), failed);
			signal?.removeEventListener("abort", abort);
			this.pending.delete(id);
		}
	}

	async activeSessions(): Promise<number> {
		if (this.exited) return 0;
		return this.request({ kind: "activeSessions" });
	}

	send(command: BackendControl): void {
		this.child.postMessage(command);
	}

	stop(): Promise<void> {
		if (this.exited) return Promise.resolve();
		this.stopping = true;
		return new Promise<void>((resolve) => {
			const timer = setTimeout(() => this.child.kill(), 10_000).unref();
			this.child.once("exit", () => { clearTimeout(timer); resolve(); });
			this.child.postMessage({ kind: "dispose" } satisfies BackendCommand);
		});
	}
}
