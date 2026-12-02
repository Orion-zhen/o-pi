import { parentPort } from "node:worker_threads";
import { createCanvas, ImageData } from "@napi-rs/canvas";
import { decodeHeic } from "./heic-decode.ts";
import type { HeicPngResult } from "./heic.ts";
import type { WorkerTaskResponse } from "../worker-runtime/worker-task-pool.ts";

if (parentPort === null) throw new Error("HEIC worker requires a parent port");
const port = parentPort;
port.on("message", async (source: Uint8Array) => {
	let response: WorkerTaskResponse<HeicPngResult>;
	try {
		const image = await decodeHeic(source);
		if ("error" in image) {
			response = { result: image };
		} else {
			const canvas = createCanvas(image.width, image.height);
			canvas.getContext("2d").putImageData(new ImageData(image.data, image.width, image.height), 0, 0);
			const bytes = new Uint8Array(await canvas.encode("png"));
			response = { result: { bytes, imageCount: image.imageCount } };
		}
	} catch (error) {
		response = { error: error instanceof Error ? error.message : String(error) };
	}
	port.postMessage(response);
});
