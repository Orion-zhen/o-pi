import { WorkerTaskPool } from "../../workers/worker-task-pool.ts";
import type { HeicPngResult } from "./types.ts";

export async function convertHeicToPng(bytes: Uint8Array, signal: AbortSignal): Promise<HeicPngResult> {
	const pool = new WorkerTaskPool<Uint8Array, HeicPngResult>(new URL("./heic-worker.ts", import.meta.url), 1);
	try {
		return await pool.run(bytes, signal);
	} finally {
		pool.dispose();
	}
}
