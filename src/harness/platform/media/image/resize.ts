import type { ModelImageResizeOptions } from "@earendil-works/pi-ai";
import { packaging } from "../../installation.ts";
import { Worker } from "node:worker_threads";
import {
	IMAGE_RESIZE_WORKER_RESPONSE_TYPE,
	type ResizedImage,
	type ResizeImageWorkerResponse,
	resizeImageInProcess,
} from "./resize-core.ts";

export type { ResizedImage } from "./resize-core.ts";

function isResizeImageWorkerResponse(value: unknown): value is ResizeImageWorkerResponse {
	return (
		value !== null && typeof value === "object" && "type" in value && value.type === IMAGE_RESIZE_WORKER_RESPONSE_TYPE
	);
}

async function resizeImageInWorker(
	workerSpecifier: string | URL,
	inputBytes: Uint8Array,
	mimeType: string,
	options?: ModelImageResizeOptions,
): Promise<ResizedImage | null> {
	const worker = new Worker(workerSpecifier);
	try {
		const inputBytesForWorker = new Uint8Array(inputBytes);
		return await new Promise<ResizedImage | null>((resolve, reject) => {
			worker.on("message", (message: unknown) => {
				if (!isResizeImageWorkerResponse(message)) return;
				if ("error" in message) reject(new Error(message.error));
				else resolve(message.result);
			});
			worker.once("error", reject);
			worker.once("exit", code => reject(new Error(`Image resize worker exited with code ${code}`)));
			worker.postMessage(
				{
					inputBytes: inputBytesForWorker,
					mimeType,
					options,
				},
				[inputBytesForWorker.buffer],
			);
		});
	} finally {
		await worker.terminate().catch(() => undefined);
	}
}

export async function resizeImage(
	inputBytes: Uint8Array,
	mimeType: string,
	options?: ModelImageResizeOptions,
): Promise<ResizedImage | null> {
	const workerUrl = packaging === "binary" ? "./image-resize-worker.ts"
		: new URL(packaging === "source" ? "./image-resize-worker.ts" : "./image-resize-worker.js", import.meta.url);

	try {
		return await resizeImageInWorker(workerUrl, inputBytes, mimeType, options);
	} catch {
		return resizeImageInProcess(inputBytes, mimeType, options);
	}
}

export function formatDimensionNote(result: ResizedImage): string | undefined {
	if (!result.wasResized) {
		return undefined;
	}

	const scale = result.originalWidth / result.width;
	return `[Image: original ${result.originalWidth}x${result.originalHeight}, displayed at ${result.width}x${result.height}. Multiply coordinates by ${scale.toFixed(2)} to map to original image.]`;
}
