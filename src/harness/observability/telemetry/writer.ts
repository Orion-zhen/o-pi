import { createWriteStream, type WriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { finished } from "node:stream/promises";
import { retainStoragePath } from "../../platform/storage/active.ts";
import { telemetryRunsDirectory } from "../../platform/storage/paths.ts";
import type { TelemetryRecord } from "./types.ts";

/** 每次运行独占一个按序追加的文件。 */
export class JsonlTelemetryWriter {
	readonly #done: Promise<void>;

	private constructor(private readonly stream: WriteStream, file: string, onError: (error: unknown) => void) {
		const release = retainStoragePath(file);
		this.#done = finished(stream).catch(onError).finally(release);
	}

	static async open(runId: string, onError: (error: unknown) => void): Promise<JsonlTelemetryWriter> {
		const directory = telemetryRunsDirectory();
		await mkdir(directory, { recursive: true, mode: 0o700 });
		const file = path.join(directory, `${runId}.jsonl`);
		return new JsonlTelemetryWriter(createWriteStream(file, { flags: "wx", mode: 0o600 }), file, onError);
	}

	append(record: TelemetryRecord): void {
		this.stream.write(`${JSON.stringify(record)}\n`);
	}

	close(): Promise<void> {
		this.stream.end();
		return this.#done;
	}
}
