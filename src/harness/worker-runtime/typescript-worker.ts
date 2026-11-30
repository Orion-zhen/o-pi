import { Worker } from "node:worker_threads";
import path from "node:path";
import { installationRoot, packaging } from "../runtime/paths.ts";

export function createTypeScriptWorker(entry: URL): Worker {
	return new Worker(packaging === "source"
		? entry
		: path.join(installationRoot(), "workers", `${path.basename(entry.pathname, ".ts")}.mjs`));
}
