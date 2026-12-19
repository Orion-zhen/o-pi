import { parentPort } from "node:worker_threads";
import type { WorkerTaskResponse } from "../../workers/worker-task-pool.ts";
import { resizeImageInProcess, type ResizedImage, type ResizeImageRequest } from "./resize-core.ts";

const port = parentPort;
if (!port) throw new Error("Image resize worker requires a parent port");

port.once("message", async ({ inputBytes, mimeType, options }: ResizeImageRequest) => {
	let response: WorkerTaskResponse<ResizedImage | null>;
	try {
		response = { result: await resizeImageInProcess(inputBytes, mimeType, options) };
	} catch (error) {
		response = { error: error instanceof Error ? error.message : String(error) };
	}
	port.postMessage(response);
});
