import type { UtilityProcess } from "electron";
import type { DesktopDiagnostics } from "../diagnostics/recorder.ts";
import type { AuthorizedFile } from "../../host/workspace/file-resource.ts";
import type { ClientQueryResults } from "../../protocol/queries.ts";
import type { BackendCommand, BackendControl, BackendMessage, BackendRequest, DesktopEvent, ResourceCall } from "./contract.ts";

export class BackendClient {
	private nextId = 0;
	private readonly pending = new Map<number, PromiseWithResolvers<unknown>>();
	private exited = false;
	stopping = false;

	constructor(private readonly child: UtilityProcess, private readonly diagnostics: DesktopDiagnostics, onEvent: (event: DesktopEvent) => void) {
		child.on("message", (message: BackendMessage) => {
			switch (message.kind) {
				case "requestReceived": this.diagnostics.backend(String(message.id), message.at); return;
				case "userAvailable": this.diagnostics.user(message.sessionId, message.userTimestamp, message.at); return;
				case "result": this.pending.get(message.id)?.resolve(message.value); return;
				case "error": this.pending.get(message.id)?.reject(new Error(message.message)); return;
				default: if (!this.stopping) onEvent(message);
			}
		});
		child.once("exit", (code) => {
			this.exited = true;
			for (const task of this.pending.values()) task.reject(new Error(`SDK 后端已退出 (${code})`));
		});
	}

	private async request<T>(request: BackendRequest): Promise<T> {
		let failed = true;
		try {
			if (this.exited || this.stopping) throw new Error("SDK 后端不可用。");
			const task = Promise.withResolvers<unknown>();
			this.pending.set(request.id, task);
			this.child.postMessage(request);
			const result = await task.promise;
			failed = false;
			return result as T;
		} finally {
			this.pending.delete(request.id);
			if (request.kind === "action" && request.traced) this.diagnostics.result(String(request.id), failed);
		}
	}

	action(value: unknown, sessionId: unknown, submittedAt?: number): Promise<unknown> {
		const id = this.nextId++;
		const input = { value, sessionId };
		const traced = this.diagnostics.request(String(id), input, submittedAt);
		return this.request({ kind: "action", id, input, traced });
	}

	query(value: unknown, sessionId: unknown): Promise<unknown> {
		return this.request({ kind: "query", id: this.nextId++, input: { value, sessionId } });
	}

	exportSession(sessionId: unknown, format: unknown): Promise<ClientQueryResults["export"]> {
		const input = { sessionId, value: { query: "export", format } };
		return this.request({ kind: "query", id: this.nextId++, input });
	}

	private async resource<T>(call: ResourceCall, signal: AbortSignal): Promise<T> {
		signal.throwIfAborted();
		const id = this.nextId++;
		const abort = () => this.send({ kind: "cancelResource", id });
		signal.addEventListener("abort", abort, { once: true });
		try { return await this.request<T>({ ...call, id }); }
		finally { signal.removeEventListener("abort", abort); }
	}

	openResource(token: string, signal: AbortSignal): Promise<AuthorizedFile | null> {
		return this.resource({ kind: "resource", token }, signal);
	}
	readResourceBlock(token: string, position: number, length: number, signal: AbortSignal): Promise<Uint8Array> {
		return this.resource({ kind: "resourceBlock", token, position, length }, signal);
	}
	async activeSessions(): Promise<number> {
		return this.exited ? 0 : this.request<number>({ kind: "activeSessions", id: this.nextId++ });
	}

	readonly reportError = (error: unknown) => {
		this.send({ kind: "feedback", message: error instanceof Error ? error.message : String(error), tone: "error" });
	};
	send(command: BackendControl): void {
		if (!this.exited && !this.stopping) this.child.postMessage(command);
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
