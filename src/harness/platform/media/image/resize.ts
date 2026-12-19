import type { ModelImageResizeOptions } from "@earendil-works/pi-ai";
import { packaging } from "../../installation.ts";
import { Worker } from "node:worker_threads";
import type { WorkerTaskResponse } from "../../workers/worker-task-pool.ts";
import type { ResizedImage, ResizeImageRequest } from "./resize-core.ts";

export type { ResizedImage } from "./resize-core.ts";

export async function resizeImage(
	inputBytes: Uint8Array,
	mimeType: string,
	options?: ModelImageResizeOptions,
): Promise<ResizedImage | null> {
	const workerUrl = packaging === "binary" ? "./image-resize-worker.ts"
		: new URL(packaging === "source" ? "./image-resize-worker.ts" : "./image-resize-worker.js", import.meta.url);
	const worker = new Worker(workerUrl);
	try {
		const bytes = new Uint8Array(inputBytes);
		return await new Promise<ResizedImage | null>((resolve, reject) => {
			worker.once("message", (message: WorkerTaskResponse<ResizedImage | null>) => {
				if ("error" in message) reject(new Error(message.error));
				else resolve(message.result);
			});
			worker.once("error", reject);
			worker.once("exit", code => reject(new Error(`Image resize worker exited with code ${code}`)));
			worker.postMessage({ inputBytes: bytes, mimeType, options } satisfies ResizeImageRequest, [bytes.buffer]);
		});
	} finally {
		await worker.terminate().catch(() => undefined);
	}
}

export function formatDimensionNote(result: ResizedImage): string | undefined {
	if (!result.wasResized) {
		return undefined;
	}

	const scale = result.originalWidth / result.width;
	return `[Image: original ${result.originalWidth}x${result.originalHeight}, displayed at ${result.width}x${result.height}. Multiply coordinates by ${scale.toFixed(2)} to map to original image.]`;
}
