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
		// 逐棵释放语法树，避免同一线程内的其他文件占用当前文件的分析时限。
		const result: SyntaxFileIndex[] = [];
		for (const file of files) result.push(await analyzeCodeFile(file.path, file.text));
		response = { result };
	} catch (error) {
		response = { error: error instanceof Error ? error.message : String(error) };
	}
	workerPort.postMessage(response);
});
