import { describe, expect, it, vi } from "vitest";
import { createGrepTestContext } from "./fixtures.ts";

vi.mock("../../../../../src/harness/platform/workers/typescript-worker.ts", async () => {
	const { Worker } = await import("node:worker_threads");
	return {
		createTypeScriptWorker: () => new Worker([
			"const { parentPort } = require('node:worker_threads');",
			"parentPort.on('message', () => { throw new Error('simulated grep worker failure'); });",
		].join("\n"), { eval: true }),
	};
});

const { seed, useConfig, grep } = createGrepTestContext();

describe("grep worker fallback", () => {
	it("worker 非取消异常后不在主线程重试，并保留 verified 文本命中", async () => {
		await useConfig({ grep_ast_max_file_bytes: 300_000 });
		const prefix = "export function WorkerNeedle() { return true; }\n";
		await seed("worker.ts", prefix + " ".repeat(262_144 - Buffer.byteLength(prefix)));
		expect(await grep("WorkerNeedle")).toMatchObject({
			status: "success", stats: { parsed_files: 0 },
			regions: [expect.objectContaining({ path: "worker.ts", kind: "text", query_match: "verified", match_lines: [1] })],
		});
	});
});
