import { parentPort } from "node:worker_threads";
import type { WorkerTaskResponse } from "../../../../platform/workers/worker-task-pool.ts";
import type { LineMatch, RegexRequest } from "./regex-matcher.ts";

if (parentPort === null) throw new Error("grep regex worker requires a parent port");
const port = parentPort;
port.on("message", ({ source, lines }: RegexRequest) => {
	const regex = new RegExp(source, "u");
	const result = lines.map((line) => {
		const match = regex.exec(line);
		return match === null ? undefined : { start: match.index, end: match.index + match[0].length };
	});
	port.postMessage({ result } satisfies WorkerTaskResponse<Array<LineMatch | undefined>>);
});
