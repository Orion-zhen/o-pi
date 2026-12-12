import { parentPort } from "node:worker_threads";

import { analyzeCodeFile } from "../../../../workspace/code-index/parser.ts";
import type { SyntaxFileIndex } from "../../../../workspace/code-index/types.ts";
import type { WorkerTaskResponse } from "../../../../platform/workers/worker-task-pool.ts";
import type { GrepParseFile } from "./parser-pool.ts";

if (parentPort === null) throw new Error("grep parser worker requires a parent port");
const workerPort = parentPort;

workerPort.on("message", async (files: GrepParseFile[]) => {
	let response: WorkerTaskResponse<SyntaxFileIndex[]>;
	try {
		const result = await Promise.all(files.map((file) => analyzeCodeFile(file.path, file.text)));
		response = { result };
	} catch (error) {
		response = { error: error instanceof Error ? error.message : String(error) };
	}
	workerPort.postMessage(response);
});
