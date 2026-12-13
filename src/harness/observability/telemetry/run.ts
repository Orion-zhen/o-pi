import type { CallBatch, CallRecord, RunRecord, TelemetryFacts, ToolTelemetry } from "./types.ts";
import type { JsonlTelemetryWriter } from "./writer.ts";

export type ReadRevision = typeof import("./revision.ts").captureGitRevision;
export type Projectors = ToolTelemetry<unknown, unknown>;
type Turn = Pick<CallRecord, "turn_index" | "model" | "selected_model" | "thinking">;

export interface PendingCall {
	metadata: Pick<CallRecord, "call_id" | "tool" | "call_index" | "started_at" | "parent_call_id" | "batch"> & Turn;
	rawArgs: unknown;
	projectors: Projectors | undefined;
	inputFacts?: TelemetryFacts;
	resultFacts?: TelemetryFacts;
	repair?: CallRecord["repair"];
}

export class TelemetryRun {
	readonly pending = new Map<string, PendingCall>();
	readonly pendingByArgs = new Map<unknown, PendingCall>();
	readonly batches = new Map<string, CallBatch>();
	readonly calls: CallRecord[] = [];
	turn?: Turn;
	nextCallIndex = 0;
	enabled = true;
	#writer?: JsonlTelemetryWriter;
	#initializing?: Promise<void>;
	#closing?: Promise<void>;

	constructor(readonly header: RunRecord, private readonly readRevision: ReadRevision, private readonly onChange: () => void) {}

	get collecting(): boolean { return this.enabled && this.#closing === undefined; }

	pendingCall(id: string, tool: string): PendingCall {
		const call = this.pending.get(id);
		if (call === undefined || call.metadata.tool !== tool) throw new Error(`Telemetry completion does not match pending call: ${tool}`);
		return call;
	}

	append(record: CallRecord): void {
		this.calls.push(record);
		if (this.#writer) this.#writer.append(record);
		else this.#initializing ??= this.initialize();
	}

	private async initialize(): Promise<void> {
		try {
			const { JsonlTelemetryWriter } = await import("./writer.ts");
			const writer = await JsonlTelemetryWriter.open(this.header.run_id, () => this.disable());
			const git = await this.readRevision(this.header.cwd).catch(() => undefined);
			this.#writer = writer;
			if (!this.enabled) return;
			if (git) { this.header.git = git; this.onChange(); }
			writer.append(this.header);
			for (const call of this.calls) writer.append(call);
		} catch {
			this.disable();
		}
	}

	close(): Promise<void> {
		this.clearPending();
		return this.#closing ??= this.flushAndClose();
	}

	private async flushAndClose(): Promise<void> {
		await this.#initializing;
		await this.#writer?.close();
	}

	private disable(): void {
		if (!this.enabled) return;
		this.enabled = false;
		this.clearPending();
		this.calls.length = 0;
		this.onChange();
	}

	private clearPending(): void {
		this.pending.clear();
		this.pendingByArgs.clear();
		this.batches.clear();
	}
}
