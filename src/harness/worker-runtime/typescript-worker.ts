import { Worker } from "node:worker_threads";
import path from "node:path";
import { packagedResourceDir } from "../runtime/paths.ts";

export function createTypeScriptWorker(entry: URL): Worker {
	return new Worker(packagedResourceDir === undefined
		? entry
		: path.join(packagedResourceDir, "workers", `${path.basename(entry.pathname, ".ts")}.mjs`));
}
